import { DEFAULT_TERMINAL_THEMES } from '#shared/terminal-themes/defaults'
import type { DataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TerminalAccountRefusalView } from './TerminalAccountRefusalView'

/** Both terminal backgrounds side by side, so each app theme also shows the opposite terminal. */
function Panes({
  refusal,
  height,
  canRetry = true
}: {
  refusal: DataAccountRefusal
  height: number
  canRetry?: boolean
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-2">
      {(['Ghostty Default Style Dark', 'Builtin Tango Light'] as const).map((theme) => (
        <div key={theme} className="relative" style={{ height }}>
          <TerminalAccountRefusalView
            refusal={refusal}
            canRetry={() => canRetry}
            lightSurface={theme.includes('Light')}
            background={DEFAULT_TERMINAL_THEMES[theme].background ?? ''}
            onRetry={() => new Promise(() => {})}
            onStarted={() => {}}
          />
        </div>
      ))}
    </div>
  )
}

export const removed = defineFixture({
  width: 1334,
  render: () => <Panes refusal={{ provider: 'opencode', reason: 'removed' }} height={768} />
})

export const unreadable = defineFixture({
  width: 1334,
  render: () => <Panes refusal={{ provider: 'opencode', reason: 'unreadable' }} height={768} />
})

export const unreadableWithoutRetry = defineFixture({
  width: 1334,
  render: () => (
    <Panes refusal={{ provider: 'opencode', reason: 'unreadable' }} height={768} canRetry={false} />
  )
})

export const trying = defineFixture({
  width: 700,
  interact: (frame) => frame.querySelector('button')?.click(),
  render: () => <Panes refusal={{ provider: 'devin', reason: 'unreadable' }} height={300} />
})

export const lowSplit = defineFixture({
  width: 520,
  render: () => <Panes refusal={{ provider: 'muse', reason: 'removed' }} height={110} />
})
