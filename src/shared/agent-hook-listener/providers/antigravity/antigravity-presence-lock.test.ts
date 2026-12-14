import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENT_STATUS_PERSISTED_HYDRATION_MODE } from '../../../agent-status/transport/agent-status-legacy-adapter'
import { admitLegacyAgentStatus, createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { probeAntigravitySideConversation } from './antigravity-presence-lock'

const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'
const MAIN = '11111111-1111-4111-8111-111111111111'
const BTW = '22222222-2222-4222-8222-222222222222'
const OTHER = '33333333-3333-4333-8333-333333333333'

const transcriptOf = (dir: string, id: string, segment = 'brain'): string =>
  join(dir, segment, id, '.system_generated', 'logs', 'transcript.jsonl')

it('reads a side conversation from lock files that persist on disk, and fails open on anything else', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-agy-presence-'))
  try {
    await mkdir(dirname(transcriptOf(dir, MAIN)), { recursive: true })
    await writeFile(
      transcriptOf(dir, MAIN),
      `${JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Main' })}\n`
    )
    const state = createHookListenerState()
    const root = normalizeHookPayload(
      state,
      'antigravity',
      {
        paneKey: PANE,
        hook_event_name: 'PreInvocation',
        payload: { conversationId: MAIN, transcriptPath: transcriptOf(dir, MAIN), prompt: 'Main' }
      },
      'production'
    )
    expect(root?.providerSession?.transcriptPath).toBe(transcriptOf(dir, MAIN))
    if (root) {
      admitLegacyAgentStatus(
        state,
        'main-status-hydration',
        root,
        AGENT_STATUS_PERSISTED_HYDRATION_MODE
      )
    }
    const probe = (overrides: { conversationId?: string; transcriptPath?: string } = {}) =>
      probeAntigravitySideConversation({
        state,
        paneKey: PANE,
        knownRootId: MAIN,
        conversationId: BTW,
        transcriptPath: transcriptOf(dir, BTW),
        wanted: () => true,
        ...overrides
      })

    // No presence dir yet.
    expect(await probe()).toBe(false)
    await mkdir(join(dir, 'presence'))
    await writeFile(join(dir, 'presence', `${MAIN}.lock`), '')
    expect(await probe()).toBe(true)
    // Windows separators, a capitalized Brain segment and chunked transcripts name the same dir.
    expect(
      await probe({
        transcriptPath: `${dir}\\Brain\\${BTW}\\.system_generated\\logs\\chunks\\transcript_full\\0001.jsonl`
      })
    ).toBe(true)
    // A pathless hook falls back to the root's transcript dir.
    expect(await probe({ transcriptPath: undefined })).toBe(true)
    // Unparseable or mismatched transcript paths and unsafe ids fail open.
    expect(await probe({ transcriptPath: transcriptOf(dir, BTW, 'synthetic') })).toBe(false)
    expect(await probe({ transcriptPath: transcriptOf(dir, OTHER) })).toBe(false)
    expect(await probe({ conversationId: `../${MAIN}`, transcriptPath: undefined })).toBe(false)

    // A conversation that was ever foreground keeps its lock file, so it is never a side chat.
    await writeFile(join(dir, 'presence', `${BTW}.lock`), '')
    expect(await probe()).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
