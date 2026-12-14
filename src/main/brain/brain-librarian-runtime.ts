// Runs the librarian on this host's automation tick. It reads the AI Vault session list (already
// scanned off the main thread), asks the owner's text agent once, and files proposals.
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { BrainRemote } from './brain-ops'
import {
  LIBRARIAN_FIRST_LOOKBACK_MS,
  librarianDigest,
  librarianDue,
  librarianPrompt,
  librarianProposals,
  librarianSessions
} from './brain-librarian'
import { BRAIN_GLOBAL_SCOPE } from '../../shared/brain/brain-types'
import type {
  AiVaultListArgs,
  AiVaultSession
} from '../../shared/ai-vault/contracts/ai-vault-types'
import { isTextTaskRequestSession } from '../ai-vault/parsing/text-task-request-sessions'
import { resolveCommitMessageSettings } from '../text-generation/commit-message-text-generation'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'
import { resolveGenerationTarget } from '../agent-hooks/first-work/first-work-generation-target'
import { generateBrainLibrarianDraft } from '../text-generation/requests/brain-librarian-generation-request'

const LIBRARIAN_FOLDER = 'topo-brain-librarian'

export type BrainLibrarianRuntime = {
  brain(): BrainRemote
  listAiVaultSessions(args?: AiVaultListArgs): Promise<{ sessions: AiVaultSession[] }>
  getCommitMessageAgentEnvironmentResolvers(): CommitMessageAgentEnvironmentResolvers | undefined
}

export type BrainLibrarianOutcome =
  | { status: 'not-due' | 'nothing-new' }
  | { status: 'proposed'; count: number }
  | { status: 'failed'; reason: string }

/** Its own runs are sessions too; skipping their folder keeps it from reading itself. */
const ownRun = (session: AiVaultSession): boolean =>
  isTextTaskRequestSession(session) ||
  (session.cwd !== null && basename(session.cwd) === LIBRARIAN_FOLDER)

export async function runBrainLibrarian(
  runtime: BrainLibrarianRuntime,
  settings: Parameters<typeof resolveCommitMessageSettings>[0],
  now = Date.now()
): Promise<BrainLibrarianOutcome> {
  const brain = runtime.brain()
  const lastRun = await brain.librarianLastRun()
  if (!librarianDue(lastRun, now)) {
    return { status: 'not-due' }
  }
  const known = (await brain.pages()).map((page) => page.title)
  // An owner who never saved a page hasn't started using the brain: no nightly model runs for them.
  if (known.length === 0) {
    return { status: 'not-due' }
  }
  const since = lastRun ?? now - LIBRARIAN_FIRST_LOOKBACK_MS
  const { sessions } = await runtime.listAiVaultSessions({})
  const picked = librarianSessions(sessions, since, ownRun)
  const digest = librarianDigest(picked)
  if (!digest) {
    await brain.markLibrarianRun(now)
    return { status: 'nothing-new' }
  }
  const resolved = resolveCommitMessageSettings(settings, undefined, 'conversationName')
  if (!resolved.ok) {
    return { status: 'failed', reason: resolved.error }
  }
  const cwd = join(tmpdir(), LIBRARIAN_FOLDER)
  await mkdir(cwd, { recursive: true })
  const target = await resolveGenerationTarget(
    { worktreeId: 'brain-librarian', cwd },
    resolved.params.agentId,
    {
      getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers(),
      getGenerationRuntime: () => ({ kind: 'host' })
    }
  )
  if (!target) {
    return { status: 'failed', reason: `could not prepare ${resolved.params.agentId}` }
  }
  const draft = await generateBrainLibrarianDraft({
    prompt: librarianPrompt(digest, known),
    params: resolved.params,
    target: target.kind === 'local' ? { ...target, laneId: randomUUID() } : target
  })
  if (!draft.ok) {
    return { status: 'failed', reason: draft.error }
  }
  const ids = new Set(picked.map((session) => session.sessionId))
  const proposals = librarianProposals(draft.raw, known)
  for (const fact of proposals) {
    await brain.propose({
      scope: BRAIN_GLOBAL_SCOPE,
      title: fact.title,
      body: fact.body,
      reason: fact.reason ? `librarian: ${fact.reason}` : 'librarian',
      sources: (fact.sources ?? []).filter((id) => ids.has(id)),
      proposedBy: 'agent'
    })
  }
  await brain.markLibrarianRun(now)
  return { status: 'proposed', count: proposals.length }
}

/** Rides the automation scheduler's minute tick; one run at a time, failures retried next tick. */
export function bindBrainLibrarianToAutomations(
  service: { onTick: (() => void) | null },
  runtime: BrainLibrarianRuntime,
  getSettings: () => Parameters<typeof resolveCommitMessageSettings>[0]
): void {
  const previous = service.onTick
  let running = false
  let retryAfter = 0
  service.onTick = () => {
    previous?.()
    const now = Date.now()
    if (running || now < retryAfter) {
      return
    }
    running = true
    void runBrainLibrarian(runtime, getSettings(), now)
      .then((outcome) => {
        if (outcome.status === 'failed') {
          retryAfter = now + 60 * 60 * 1000
          console.warn('[brain] librarian failed:', outcome.reason)
        }
      })
      .catch((error: unknown) => {
        retryAfter = now + 60 * 60 * 1000
        console.warn('[brain] librarian failed', error)
      })
      .finally(() => {
        running = false
      })
  }
}
