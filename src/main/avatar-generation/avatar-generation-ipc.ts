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

/** Shares one answer briefly. A failed one doesn't stick, and a signed-out one can be asked again sooner. */
function briefAnswer<T>(ask: () => Promise<T>, isSignedOut: (answer: T) => boolean) {
  let cached: { at: number; value: Promise<T>; hasSignedOut: boolean } | null = null
  return {
    read: (allowSignedOutRefresh = false): Promise<T> => {
      const age = cached ? Date.now() - cached.at : Infinity
      if (
        cached &&
        age <= CAPABILITY_TTL_MS &&
        !(allowSignedOutRefresh && cached.hasSignedOut && age > SIGNED_OUT_REFRESH_MIN_MS)
      ) {
        return cached.value
      }
      const value = ask()
      const entry = { at: Date.now(), value, hasSignedOut: false }
      cached = entry
      void value.then(
        (answer) => {
          entry.hasSignedOut = isSignedOut(answer)
        },
        () => {
          if (cached === entry) {
            cached = null
          }
        }
      )
      return value
    },
    forget: (): void => {
      cached = null
    }
  }
}

export function registerAvatarGenerationHandlers(
  agentEnvironment: () => CommitMessageAgentEnvironmentResolvers | undefined,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const runs = new Map<string, AbortController>()

  // Never fall back to the default account when the selected one fails to prepare.
  const envFor: AvatarAgentEnv = async (agent) => {
    const prepared = await prepareLocalCommitMessageAgentEnv(agent, agentEnvironment())
    return prepared.ok ? prepared.env : null
  }
  const installed = briefAnswer(
    () => probeAvatarGenerationCapability(envFor),
    ({ agents }) => agents.some((entry) => entry.status === 'signed-out')
  )
  // Apart from `installed`, so an answer about versions never passes for one about the sign-in.
  const antigravitySignIn = briefAnswer(
    async () => {
      const { antigravityAvatarSignIn } = await import('./antigravity-avatar-sign-in')
      const env = await envFor('antigravity')
      return env === null ? 'ready' : antigravityAvatarSignIn(env ?? process.env)
    },
    (status) => status === 'signed-out'
  )
  const forgetSignIns = (): void => {
    installed.forget()
    antigravitySignIn.forget()
  }

  if (ipc === ipcMain) {
    ipcMain.removeHandler('avatarGeneration:capability')
    ipcMain.removeHandler('avatarGeneration:antigravitySignIn')
    ipcMain.removeHandler('avatarGeneration:generate')
    ipcMain.removeHandler('avatarGeneration:cancel')
  }
  ipc.handle('avatarGeneration:capability', () =>
    installed.read(true).catch((error: unknown) => {
      console.error('[avatar-generation] Capability probe failed:', error)
      return { agents: [] } satisfies AvatarGenerationCapability
    })
  )
  ipc.handle('avatarGeneration:antigravitySignIn', () =>
    antigravitySignIn.read(true).catch((error: unknown) => {
      console.error('[avatar-generation] Antigravity sign-in check failed:', error)
      // Unknown, as when it is slow.
      return 'ready' as const
    })
  )

  ipc.handle(
    'avatarGeneration:generate',
    async (event, raw: unknown): Promise<AvatarGenerationResult> => {
      const { requestId, description, agent } = GenerateArgs.parse(raw)
      // Registered before any await, so a cancel during the probe still lands.
      runs.get(requestId)?.abort()
      const controller = new AbortController()
      runs.set(requestId, controller)
      const releaseOwner = abortWhenOwnerDocumentEnds(event.sender, controller)
      // The picker offers only agents the probe found; a stale pick is refused, not swapped.
      const found = (await installed.read().catch(() => null))?.agents.find(
        (entry) => entry.agent === agent
      )
      const status =
        found?.status === 'checking'
          ? await antigravitySignIn.read().catch(() => undefined)
          : found?.status
      if (status !== 'ready') {
        releaseOwner()
        if (runs.get(requestId) === controller) {
          runs.delete(requestId)
        }
        if (status === 'signed-out') {
          // The next click probes again, so signing in elsewhere takes effect at once.
          forgetSignIns()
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
          forgetSignIns()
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
