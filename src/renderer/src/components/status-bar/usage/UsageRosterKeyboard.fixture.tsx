import React, { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CodexResetActionButton, CodexResetConfirmation } from '../accounts/CodexResetCredits'
import { isUsageDialogTarget, ProviderDetailsMenu } from './ProviderDetailsMenu'
import { UsageRosterPanel } from './UsageRosterPanel'
import { handleUsageRosterTab } from './UsageRefreshButton'

const noop = (): void => {}
const providers: ProviderRateLimits[] = [
  {
    provider: 'codex',
    status: 'ok',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    error: null,
    updatedAt: 1
  },
  {
    provider: 'grok',
    status: 'error',
    session: null,
    weekly: null,
    error: 'Network unreachable',
    updatedAt: 1,
    usageMetadata: { failureKind: 'network' }
  }
]

function KeyboardRoster(): React.JSX.Element {
  const [events, setEvents] = useState<string[]>([])
  const [confirm, setConfirm] = useState(false)
  const record = (event: string): void => setEvents((current) => [...current, event])
  return (
    <div className="h-[600px] p-4">
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent
          variant="picker"
          onKeyDownCapture={handleUsageRosterTab}
          style={{ width: 282, animation: 'none' }}
          onInteractOutside={(event) => {
            if (isUsageDialogTarget(event.target)) {
              event.preventDefault()
            }
          }}
        >
          <UsageRosterPanel
            providers={providers}
            display="used"
            statusBarUsageMode="compact"
            onStatusBarUsageModeChange={noop}
            isRefreshing={false}
            onRefresh={() => record('refresh all')}
            onRefreshProvider={(provider) => record(`refresh ${provider}`)}
            onOpenProvider={(provider) => record(`open ${provider}`)}
            onSignIn={noop}
            canSignIn={() => false}
            onManageAccounts={() => record('manage')}
            onUsageDetails={() => record('details')}
            renderRow={(provider, _row, buildRow) =>
              provider.provider === 'codex' ? (
                <ProviderDetailsMenu
                  provider={provider}
                  asSubmenu
                  ariaLabel="Codex details"
                  triggerContent={buildRow(
                    <CodexResetActionButton
                      resetCreditCount={1}
                      isRedeemingReset={false}
                      onReset={() => {
                        record('reset requested')
                        setConfirm(true)
                      }}
                      stopRowEvents
                    />
                  )}
                  dialog={
                    <CodexResetConfirmation
                      open={confirm}
                      onOpenChange={setConfirm}
                      skipFutureResetConfirm={false}
                      onSkipChange={noop}
                      isRedeemingReset={false}
                      onConfirm={() => {
                        record('reset confirmed')
                        setConfirm(false)
                      }}
                    />
                  }
                />
              ) : null
            }
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <output className="absolute bottom-4 left-4" data-keyboard-events>
        {events.join('; ')}
      </output>
    </div>
  )
}

export const keyboard = defineFixture({ width: 360, render: () => <KeyboardRoster /> })
