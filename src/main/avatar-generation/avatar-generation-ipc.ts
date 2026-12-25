// Window-only: generate avatar options with a local image-capable agent. Desktop only, so no
// paired client or runtime RPC reaches this; the picked image saves through the normal upload.
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  AVATAR_IMAGE_AGENTS,
  MAX_AVATAR_DESCRIPTION_CHARS,
  type AvatarGenerationCapability,
  type AvatarGenerationResult
} from '../../shared/avatar-generation/avatar-generation-contract'
import { avatarGenerationPrompt } from '../../shared/avatar-generation/avatar-generation-prompt'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../text-generation/execution/commit-message-agent-environment'
import {
  probeAvatarGenerationCapability,
  type AvatarAgentEnv
} from './avatar-generation-capability'
import { abortWhenOwnerDocumentEnds } from './avatar-run-owner-lifetime'
import { runAvatarImageAgent } from './avatar-image-agent-run'

const GenerateArgs = lazyZodSchema(() =>
  z.object({
    requestId: z.string().min(1).max(128),
    description: z.string().trim().min(1).max(MAX_AVATAR_DESCRIPTION_CHARS),
    agent: z.enum(AVATAR_IMAGE_AGENTS)
  })
)
const CancelArgs = lazyZodSchema(() => z.object({ requestId: z.string().min(1).max(128) }))

// Sign-in can change while the picker is open, so a probe is reused only briefly.
const CAPABILITY_TTL_MS = 30_000
// Reopening the picker after signing in can re-probe sooner than the full TTL, without probing on every generate.
const SIGNED_OUT_REFRESH_MIN_MS = 2_000

export function registerAvatarGenerationHandlers(
  agentEnvironment: () => CommitMessageAgentEnvironmentResolvers | undefined,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const runs = new Map<string, AbortController>()
  let cached: {
    at: number
    value: Promise<AvatarGenerationCapability>
    hasSignedOut: boolean
  } | null = null

  // Never fall back to the default account when the selected one fails to prepare.
  const envFor: AvatarAgentEnv = async (agent) => {
    const prepared = await prepareLocalCommitMessageAgentEnv(agent, agentEnvironment())
    return prepared.ok ? prepared.env : null
  }
  const antigravitySignIn = async (env: NodeJS.ProcessEnv | undefined) =>
    (await import('./antigravity-avatar-sign-in')).antigravityAvatarSignIn(env)
  // Windows share a check still running; its answer is never kept.
  let pickerSignIn: ReturnType<typeof antigravitySignIn> | null = null
  let signOutsSeen = 0
  const capability = (allowSignedOutRefresh = false): Promise<AvatarGenerationCapability> => {
    const age = cached ? Date.now() - cached.at : Infinity
    if (
      !cached ||
      age > CAPABILITY_TTL_MS ||
      (allowSignedOutRefresh && cached.hasSignedOut && age > SIGNED_OUT_REFRESH_MIN_MS)
    ) {
      const value = probeAvatarGenerationCapability(envFor)
      const entry = { at: Date.now(), value, hasSignedOut: false }
      cached = entry
      // A failed probe must not stick for the whole TTL; remember signed-out status for picker reopen refreshes.
      void value.then(
        (found) => {
          if (cached === entry) {
            entry.hasSignedOut = found.agents.some((item) => item.status === 'signed-out')
          }
        },
        () => {
          if (cached === entry) {
            cached = null
          }
        }
      )
      return value
    }
    return cached.value
  }

  if (ipc === ipcMain) {
    ipcMain.removeHandler('avatarGeneration:capability')
    ipcMain.removeHandler('avatarGeneration:antigravitySignIn')
    ipcMain.removeHandler('avatarGeneration:generate')
    ipcMain.removeHandler('avatarGeneration:cancel')
  }
  ipc.handle('avatarGeneration:capability', () =>
    capability(true).catch((error: unknown) => {
      console.error('[avatar-generation] Capability probe failed:', error)
      return { agents: [] } satisfies AvatarGenerationCapability
    })
  )
  ipc.handle('avatarGeneration:antigravitySignIn', () => {
    pickerSignIn ??= envFor('antigravity')
      .then((env) => (env === null ? 'ready' : antigravitySignIn(env)))
      .finally(() => {
        pickerSignIn = null
      })
    return pickerSignIn
  })

  ipc.handle(
    'avatarGeneration:generate',
    async (event, raw: unknown): Promise<AvatarGenerationResult> => {
      const { requestId, description, agent } = GenerateArgs.parse(raw)
      // Registered before any await, so a cancel during the probe still lands.
      runs.get(requestId)?.abort()
      const controller = new AbortController()
      runs.set(requestId, controller)
      const signOutsBefore = signOutsSeen
      const releaseOwner = abortWhenOwnerDocumentEnds(event.sender, controller)
      // The picker offers only agents the probe found; a stale pick is refused, not swapped.
      const found = (await capability().catch(() => null))?.agents.find(
        (entry) => entry.agent === agent
      )
      if (!found || found.status === 'signed-out') {
        releaseOwner()
        if (runs.get(requestId) === controller) {
          runs.delete(requestId)
        }
        if (found) {
          // The next click probes again, so signing in elsewhere takes effect at once.
          cached = null
          return { ok: false, error: 'signed-out', agent }
        }
        return { ok: false, error: 'unavailable', agent }
      }
      try {
        const env = await envFor(agent)
        if (controller.signal.aborted) {
          return { ok: false, error: 'canceled', agent }
        }
        if (env === null) {
          return { ok: false, error: 'failed', agent }
        }
        if (agent === 'antigravity') {
          const signIn = await antigravitySignIn(env)
          if (controller.signal.aborted) {
            return { ok: false, error: 'canceled', agent }
          }
          if (signIn === 'signed-out') {
            signOutsSeen += 1
          }
          // One seen by another check or run since this was asked counts too, whatever this check says.
          if (signOutsSeen !== signOutsBefore) {
            return { ok: false, error: 'signed-out', agent }
          }
        }
        const prompt = avatarGenerationPrompt(description)
        const outcome = await runAvatarImageAgent({
          agent,
          prompt,
          env,
          signal: controller.signal
        })
        if (controller.signal.aborted) {
          return { ok: false, error: 'canceled', agent }
        }
        if (outcome.ok) {
          return { ok: true, agent, image: outcome.image }
        }
        if (outcome.error === 'signed-out') {
          cached = null
          signOutsSeen += agent === 'antigravity' ? 1 : 0
        }
        return { ok: false, error: outcome.error, agent }
      } finally {
        releaseOwner()
        if (runs.get(requestId) === controller) {
          runs.delete(requestId)
        }
      }
    }
  )

  ipc.handle('avatarGeneration:cancel', (_event, raw: unknown): void => {
    const { requestId } = CancelArgs.parse(raw)
    runs.get(requestId)?.abort()
  })
}
