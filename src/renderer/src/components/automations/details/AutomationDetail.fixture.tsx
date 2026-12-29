import { defineFixture } from '../../../component-fixtures/component-fixture'
import { automationRunFailure } from '../../../../../shared/automations/history/automation-run-failure-copy'
import { AutomationDetail } from './AutomationDetail'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import {
  makeAutomation,
  makeBot,
  makeBotAutomation,
  makeRun,
  makeRunUsage
} from '../automations-page-fixtures'

const NOW = Date.UTC(2026, 10, 9, 15, 0)
const HOUR = 60 * 60 * 1000

const PROMPT = `Scan open GitHub issues and pull requests labeled i18n in the repository.

For each item:
1. Check whether the strings it mentions are still missing from the locale files.
2. If the fix is a pure translation update, open a PR that adds the missing keys for every supported locale.
3. Otherwise leave a short comment summarizing what is missing and which files need changes.

Skip anything assigned to a human, and never close issues. Post a summary of what you changed in the automation run output.`

const automation = makeAutomation({
  name: 'GitHub i18n issue and PR scan',
  prompt: PROMPT,
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  nextRunAt: NOW + 18 * HOUR,
  precheck: { command: 'gh issue list --label i18n --json number', timeoutSeconds: 30 }
})

const noop = (): void => {}

function renderDetail(props: Partial<React.ComponentProps<typeof AutomationDetail>> = {}) {
  return (
    <div className="bg-background p-5 text-foreground">
      <AutomationDetail
        automation={automation}
        runs={[]}
        projectName="i18n Manager"
        workspaceName="i18n Manager"
        projectDefaultBaseRef="main"
        runNowAvailability={{ canRunNow: true, reason: 'available', message: null }}
        now={NOW}
        onOpenRun={noop}
        back={{ label: 'Back', onBack: () => {} }}
        onShowAllRuns={noop}
        {...props}
      />
    </div>
  )
}

export const neverRun = defineFixture({
  width: 1000,
  render: () => renderDetail()
})

export const healthy = defineFixture({
  width: 1000,
  render: () =>
    renderDetail({
      automation: { ...automation, lastRunAt: NOW - 6 * HOUR },
      runs: [
        makeRun({
          id: 'run-2',
          createdAt: NOW - 6 * HOUR,
          dispatchedAt: NOW - 6 * HOUR,
          usage: makeRunUsage({ totalTokens: 182_400, estimatedCostUsd: 1.42 })
        }),
        makeRun({
          id: 'run-1',
          createdAt: NOW - 30 * HOUR,
          dispatchedAt: NOW - 30 * HOUR,
          usage: makeRunUsage({ totalTokens: 96_100, estimatedCostUsd: 0.71 })
        })
      ]
    })
})

export const partlyPriced = defineFixture({
  width: 1000,
  render: () =>
    renderDetail({
      automation: { ...automation, lastRunAt: NOW - 6 * HOUR },
      runs: [
        makeRun({
          id: 'run-2',
          createdAt: NOW - 6 * HOUR,
          dispatchedAt: NOW - 6 * HOUR,
          usage: makeRunUsage({
            totalTokens: 182_400,
            estimatedCostUsd: 1.42,
            hasUnpricedModels: true
          })
        }),
        makeRun({
          id: 'run-1',
          createdAt: NOW - 30 * HOUR,
          dispatchedAt: NOW - 30 * HOUR,
          usage: makeRunUsage({ totalTokens: 96_100, estimatedCostUsd: 0.71 })
        })
      ]
    })
})

/** Codex counts cached tokens inside its input, so the card must not add them twice. */
export const tokenBreakdown = defineFixture({
  width: 1000,
  render: () =>
    renderDetail({
      automation: { ...automation, lastRunAt: NOW - 6 * HOUR },
      runs: [
        makeRun({
          id: 'run-2',
          createdAt: NOW - 6 * HOUR,
          dispatchedAt: NOW - 6 * HOUR,
          usage: makeRunUsage({
            inputTokens: 9_400,
            cacheReadTokens: 1_020_000,
            cacheWriteTokens: 58_200,
            outputTokens: 12_400,
            totalTokens: 1_100_000,
            estimatedCostUsd: 0.65
          })
        }),
        makeRun({
          id: 'run-1',
          createdAt: NOW - 30 * HOUR,
          dispatchedAt: NOW - 30 * HOUR,
          usage: makeRunUsage({
            provider: 'codex',
            inputTokens: 390_000,
            cacheReadTokens: 340_000,
            outputTokens: 10_000,
            totalTokens: 400_000,
            estimatedCostUsd: 0.31
          })
        })
      ]
    }),
  interact: async (frame) => {
    frame.querySelector<HTMLElement>('button.cursor-help')?.focus()
    // The card opens after its hover delay.
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const failed = defineFixture({
  width: 1000,
  render: () =>
    renderDetail({
      automation: { ...automation, lastRunAt: NOW - 2 * HOUR },
      runs: [
        makeRun({
          id: 'run-3',
          status: 'dispatch_failed',
          error: 'The agent CLI exited before the session started.',
          createdAt: NOW - 2 * HOUR,
          dispatchedAt: null,
          startedAt: NOW - 2 * HOUR
        })
      ]
    })
})

export const foldedRun = defineFixture({
  width: 1000,
  render: () =>
    renderDetail({
      automation: { ...automation, lastRunAt: NOW - 6 * HOUR },
      runs: [
        makeRun({
          id: 'run-4',
          status: 'skipped_unavailable',
          error: 'The execution host is offline.',
          scheduledFor: NOW - 8 * 24 * HOUR - 6 * HOUR,
          createdAt: NOW - 8 * 24 * HOUR - 6 * HOUR,
          dispatchedAt: null,
          startedAt: null,
          occurrenceCount: 9,
          lastOccurrenceAt: NOW - 6 * HOUR
        })
      ]
    })
})

function renderSkipped() {
  const skipped = { dispatchedAt: null, startedAt: null }
  return renderDetail({
    automation: { ...automation, lastRunAt: NOW - 6 * HOUR },
    runs: [
      makeRun({
        ...skipped,
        id: 'run-7',
        status: 'skipped_unavailable',
        ...automationRunFailure('wslBridgeOffline', {
          distro: 'Ubuntu',
          command: 'wsl --set-version Ubuntu 2'
        }),
        scheduledFor: NOW - 6 * HOUR,
        createdAt: NOW - 6 * HOUR
      }),
      makeRun({
        ...skipped,
        id: 'run-6',
        status: 'skipped_unavailable',
        ...automationRunFailure('wslDistroStopped', { distro: 'Ubuntu' }),
        scheduledFor: NOW - 30 * HOUR,
        createdAt: NOW - 30 * HOUR
      }),
      makeRun({
        ...skipped,
        id: 'run-5',
        status: 'skipped_missed',
        ...automationRunFailure('missedGraceWindow'),
        scheduledFor: NOW - 54 * HOUR,
        createdAt: NOW - 54 * HOUR
      }),
      makeRun({
        id: 'run-4',
        scheduledFor: NOW - 78 * HOUR,
        createdAt: NOW - 78 * HOUR,
        dispatchedAt: NOW - 78 * HOUR
      })
    ]
  })
}

export const skippedWide = defineFixture({ width: 1200, render: renderSkipped })
export const skippedNarrow = defineFixture({ width: 400, render: renderSkipped })

export const paused = defineFixture({
  width: 720,
  render: () =>
    renderDetail({
      automation: { ...automation, enabled: false, prompt: 'Run the nightly sweep.' }
    })
})

export const createdByPlugin = defineFixture({
  width: 1000,
  render: () =>
    renderDetail({
      automation: {
        ...automation,
        name: 'Nightly dependency check',
        prompt: 'Check for outdated dependencies and open a PR with safe upgrades.',
        precheck: null,
        createdBy: { kind: 'plugin', pluginKey: 'acme.deps', name: 'Dependency Watch' }
      }
    })
})

export const createdByEndedPlugin = defineFixture({
  width: 1000,
  render: () =>
    renderDetail({
      automation: {
        ...automation,
        name: 'Nightly dependency check',
        prompt: 'Check for outdated dependencies and open a PR with safe upgrades.',
        precheck: null,
        enabled: false,
        createdBy: {
          kind: 'plugin',
          pluginKey: 'acme.deps',
          name: 'Dependency Watch',
          endedAt: Date.UTC(2026, 10, 9, 12, 0)
        }
      }
    })
})

const BOT_PROMPT = 'Summarize what changed overnight and flag anything that needs a reply.'

function renderBotDetail(target: Parameters<typeof makeBotAutomation>[0]): React.JSX.Element {
  return renderDetail({
    automation: makeBotAutomation(target, {
      name: 'Morning digest',
      prompt: BOT_PROMPT,
      nextRunAt: NOW + 18 * HOUR
    }),
    projectName: 'Bot · Ops Helper',
    workspaceName: 'Ops Helper',
    botName: 'Ops Helper'
  })
}

export const botNewConversation = defineFixture({
  width: 1000,
  setup: () => stubBots([makeBot()]),
  render: () => renderBotDetail({ runsIn: 'new' })
})

export const botInBotChat = defineFixture({
  width: 1000,
  setup: () => stubBots([makeBot()]),
  render: () => renderBotDetail({ runsIn: 'chat' })
})

export const botInNamedChat = defineFixture({
  width: 1000,
  setup: () => stubBots([makeBot()]),
  render: () =>
    renderBotDetail({
      runsIn: 'chat',
      chat: { sessionId: 'chat-fixture-release', title: 'Release triage' }
    })
})
