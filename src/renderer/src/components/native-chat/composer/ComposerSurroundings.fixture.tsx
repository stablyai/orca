import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatNoticeRow } from '../messages/notices/NativeChatNoticeRow'
import { NativeChatComposerFooter } from './controls/NativeChatComposerFooter'
import type { NativeChatContextUsageSummary } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { workerDockFixturePane } from '../tools/tasks/dock/worker-dock-pane-fixture'
import {
  FindBar,
  RealComposer,
  Tray,
  goal,
  running
} from '../tools/tasks/dock/worker-dock-stack-fixture'
import {
  UsageLimitFixtureProviders,
  type UsageLimitFixtureState
} from '../usage/native-chat-usage-limit-fixture-state'

// Dev-only: everything drawn around the message box, every neighbour on, in main's order.
// Read composer/AGENTS.md before changing the composer or anything above or below it.
type Scene = {
  /** The worker island's list open instead of its folded pill. */
  open?: boolean
  /** A question card stands in for the composer, as a chat's does. */
  question?: boolean
  usage: UsageLimitFixtureState
}

const limitHit: UsageLimitFixtureState = {
  agent: 'Codex',
  window: 'session',
  resetIn: 134,
  auto: 'off',
  frame: true
}
const resetPassed: UsageLimitFixtureState = { agent: 'Codex', window: 'session', resetIn: -1 }

const tokenUsage: NativeChatContextUsageSummary = {
  usedTokens: 64_000,
  windowTokens: 256_000,
  percentage: 25,
  estimated: false,
  rows: [],
  tokenUsage: {
    scope: 'session',
    counts: {
      inputTokens: 80_000,
      cacheReadInputTokens: 240_000,
      cacheCreationInputTokens: 0,
      outputTokens: 12_000
    }
  }
}

// Scrolls a little above the end, so Jump to latest shows while the transcript's last rows stay in view.
async function showJumpToLatest(frame: HTMLElement): Promise<void> {
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const transcript = frame.querySelector<HTMLElement>('[data-fixture-transcript]')
  if (transcript) {
    transcript.scrollTop = transcript.scrollHeight - transcript.clientHeight - 32
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
}

function scene(width: number, { open = false, question = false, usage }: Scene) {
  return defineFixture({
    // Size the pane itself so ComponentFixtureFrame's outer padding does not steal from 320/390/720.
    render: () => (
      <div style={{ width }}>
        <UsageLimitFixtureProviders state={usage} active>
          {(block) =>
            workerDockFixturePane(
              <Tray open={open} rows={running} />,
              question ? 'both' : 'queue',
              {
                goal,
                find: (rootRef) => <FindBar rootRef={rootRef} />,
                queued: 2,
                tasks: true,
                hosted: true,
                dockTranscript: true,
                promptReplacesComposer: true,
                composer: (
                  <RealComposer
                    workspaceFooter={
                      <NativeChatComposerFooter
                        terminalTabId="fixture-composer"
                        structuredTransport={{
                          worktreeId: 'fixture-composer',
                          runtimeEnvironmentId: null
                        }}
                        contextUsageSummary={tokenUsage}
                      />
                    }
                  />
                ),
                transcriptEnd: <NativeChatNoticeRow agentName={usage.agent} block={block} />
              }
            )
          }
        </UsageLimitFixtureProviders>
      </div>
    ),
    interact: showJumpToLatest
  })
}

export const pill320 = scene(320, { usage: limitHit })
export const open320 = scene(320, { open: true, usage: limitHit })
export const question320 = scene(320, { question: true, usage: resetPassed })
export const pill390 = scene(390, { usage: limitHit })
export const open390 = scene(390, { open: true, usage: limitHit })
export const question390 = scene(390, { question: true, usage: resetPassed })
export const pill720 = scene(720, { usage: limitHit })
export const open720 = scene(720, { open: true, usage: limitHit })
export const question720 = scene(720, { question: true, usage: resetPassed })
