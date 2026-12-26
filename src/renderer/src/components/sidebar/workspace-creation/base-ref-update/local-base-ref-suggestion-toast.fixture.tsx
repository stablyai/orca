import { useEffect, useRef } from 'react'
import { Toaster } from '@/components/ui/sonner'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { LocalBaseRefUpdateSuggestion } from '../../../../../../shared/worktree/base-refs/base-ref-drift-types'
import { showLocalBaseRefUpdateSuggestionToast } from './local-base-ref-suggestion-toast'

const toastStyle = (width: number): React.CSSProperties & Record<`--${string}`, string> => ({
  '--normal-bg': 'var(--notice-surface)',
  '--normal-text': 'var(--popover-foreground)',
  '--normal-border': 'var(--notice-border)',
  '--border-radius': 'var(--radius)',
  '--width': `${width}px`
})

const settle = (ms = 400): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function SuggestionToastFrame({
  suggestion,
  width = 340
}: {
  suggestion: LocalBaseRefUpdateSuggestion
  width?: number
}): React.JSX.Element {
  const enabledRef = useRef(false)

  useEffect(() => {
    enabledRef.current = false
    showLocalBaseRefUpdateSuggestionToast(suggestion, {
      updateSettings: async (updates) => {
        if (updates.refreshLocalBaseRefOnWorktreeCreate === true) {
          enabledRef.current = true
        }
      },
      getSettings: () => ({
        ...getDefaultSettings(''),
        refreshLocalBaseRefOnWorktreeCreate: enabledRef.current
      }),
      openSettingsPage: () => {},
      openSettingsTarget: () => {}
    })
  }, [suggestion])

  return (
    <div style={{ height: 260, position: 'relative', transform: 'translateZ(0)' }}>
      <Toaster
        closeButton
        toastOptions={{ className: 'font-sans text-sm' }}
        style={toastStyle(width)}
      />
    </div>
  )
}

const defaultSuggestion: LocalBaseRefUpdateSuggestion = {
  baseRef: 'origin/main',
  localBranch: 'main',
  behind: 125
}

export const prompt = defineFixture({
  width: 400,
  render: () => <SuggestionToastFrame suggestion={defaultSuggestion} width={340} />
})

export const promptNarrow = defineFixture({
  width: 380,
  render: () => <SuggestionToastFrame suggestion={defaultSuggestion} width={320} />
})

export const promptLongestCount = defineFixture({
  width: 400,
  render: () => (
    <SuggestionToastFrame suggestion={{ ...defaultSuggestion, behind: 99999 }} width={340} />
  )
})

export const promptLongBranch = defineFixture({
  width: 380,
  render: () => (
    <SuggestionToastFrame
      suggestion={{
        baseRef: 'origin/release/2026-11-very-long-unbroken-branch-name',
        localBranch: 'release/2026-11-very-long-unbroken-branch-name',
        behind: 125
      }}
      width={320}
    />
  )
})

export const confirmed = defineFixture({
  width: 400,
  render: () => <SuggestionToastFrame suggestion={defaultSuggestion} width={340} />,
  interact: async (frame) => {
    await settle(300)
    const buttons = frame.ownerDocument.querySelectorAll<HTMLButtonElement>(
      '[data-sonner-toast] button[data-slot="button"]'
    )
    const primary = Array.from(buttons).at(-1)
    primary?.click()
    await settle(400)
  }
})
