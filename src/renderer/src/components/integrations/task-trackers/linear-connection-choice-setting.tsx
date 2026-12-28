import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AlertCircle, CheckCircle2, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsSegmentedControl'
import { useTranslate } from '@/i18n/use-translate'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { errorMessage } from '#shared/errors/error-message'
import {
  linearStatusConnection,
  type LinearConnectionChoice
} from '#shared/linear/connection-choice'
import type { LinearCardConnection } from './integration-card-connection'

export type ClaudeLinearCheck = {
  state: 'checking' | 'ok' | 'error'
  error?: string
  again: () => void
}

export function useClaudeLinearCheck(connection: LinearCardConnection): ClaudeLinearCheck | null {
  const { status, hostKey, checking, writeBlockedNote } = connection
  const picked = status.connectionChoice === 'claude' && !checking && writeBlockedNote === null
  const [result, setResult] = useState<Omit<ClaudeLinearCheck, 'again'>>({ state: 'checking' })
  const latest = useRef(0)

  const run = async (
    check: () => Promise<{ ok: boolean; error?: string; errorCode?: string }>
  ): Promise<void> => {
    const ticket = ++latest.current
    setResult({ state: 'checking' })
    const answer = await check()
    if (ticket === latest.current) {
      setResult(
        answer.ok ? { state: 'ok' } : { state: 'error', error: taskProviderErrorMessage(answer) }
      )
    }
  }
  const checkOnOpen = useRef((_justPicked: boolean) => {})
  useEffect(() => {
    const workspaceId = status.workspaces?.[0]?.id
    checkOnOpen.current = (justPicked) =>
      void run(async () =>
        workspaceId
          ? connection.test(workspaceId)
          : justPicked
            ? connection.connectViaClaude()
            : { ok: false, errorCode: 'linear.notConnected' }
      )
  })
  // Opening Settings must not undo a disconnect, so only picking Claude here connects by itself.
  const otherPickedOn = useRef<string | null>(null)
  useEffect(() => {
    if (!checking && status.connectionChoice !== 'claude') {
      otherPickedOn.current = hostKey
    }
  }, [checking, status.connectionChoice, hostKey])
  useEffect(() => {
    if (picked) {
      checkOnOpen.current(otherPickedOn.current === hostKey)
      otherPickedOn.current = null
    }
    const tickets = latest
    return () => void (tickets.current += 1)
  }, [picked, hostKey])

  if (!picked) {
    return null
  }
  const again = (): void => void run(connection.connectViaClaude)
  return result.state === 'ok' && !status.workspaces?.length
    ? {
        state: 'error',
        error: taskProviderErrorMessage({ errorCode: 'linear.notConnected' }),
        again
      }
    : { ...result, again }
}

export function LinearConnectionChoiceSetting({
  connection,
  claudeCheck,
  onDisconnect
}: {
  connection: LinearCardConnection
  claudeCheck: ClaudeLinearCheck | null
  onDisconnect: (workspaceId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const { status, statusKnown, hostLabel, writeBlockedNote } = connection
  if (!statusKnown) {
    return null
  }
  if (status.connectionChoice === undefined) {
    return hostLabel && writeBlockedNote === null ? (
      <p className="text-xs text-muted-foreground">
        {t(
          'components.integrations.linear.choiceNeedsUpdate',
          'Update Orca on {{host}} to choose between Claude and an API key.',
          { host: hostLabel }
        )}
      </p>
    ) : null
  }
  const shown = linearStatusConnection(status)
  const disabled = saving || writeBlockedNote !== null
  const choose = async (choice: LinearConnectionChoice): Promise<void> => {
    if (choice === shown) {
      return
    }
    setSaving(true)
    await connection.choose(choice).catch((error: unknown) => {
      toast.error(
        t('components.integrations.linear.choiceFailed', "Couldn't change the Linear connection."),
        { description: errorMessage(error) }
      )
    })
    setSaving(false)
  }
  const workspace = status.workspaces?.[0]
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-60">
          <p className="text-sm font-medium text-foreground">
            {t('components.integrations.linear.choiceTitle', 'Connect through')}
          </p>
          <p className="text-xs text-muted-foreground">
            {hostLabel
              ? t(
                  'components.integrations.linear.choiceHost',
                  'Applies to Linear in Tasks on {{host}}. Switching never deletes a saved key.',
                  { host: hostLabel }
                )
              : t(
                  'components.integrations.linear.choiceThisApp',
                  'Applies to Linear in Tasks in this Orca app. Switching never deletes a saved key.'
                )}
          </p>
        </div>
        <SettingsSegmentedControl<LinearConnectionChoice | ''>
          ariaLabel={t('components.integrations.linear.choiceLabel', 'Linear connection')}
          value={shown ?? ''}
          onChange={(choice) => choice && void choose(choice)}
          options={[
            {
              value: 'claude',
              label: t('components.integrations.linear.choiceClaude', 'Claude'),
              disabled
            },
            {
              value: 'apiKey',
              label: t('components.integrations.linear.choiceApiKey', 'API key'),
              disabled
            }
          ]}
        />
      </div>
      {shown === 'claude' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.integrations.linear.claudeLimits',
            'Uses the Linear connection set up in Claude Code. Orca never sees its sign-in. This connection only reads. Creating, editing and commenting, and updating an issue when its workspace card moves, need an API key or Linear sign-in. So do agents, bots and the orca linear command. To add a key, switch to API key, add it, then switch back.'
          )}
        </p>
      ) : shown === 'apiKey' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.integrations.linear.apiKeyScope',
            'Uses the API key or Linear sign-in saved in Orca.'
          )}
        </p>
      ) : null}
      {claudeCheck ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div role="status" className="min-w-0 grow basis-48 text-xs">
            {claudeCheck.state === 'checking' ? (
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
                {t('taskProviders.linear.claudeConnecting', 'Checking Claude Code...')}
              </span>
            ) : claudeCheck.state === 'ok' ? (
              <span className="flex items-center gap-1.5 text-status-success">
                <CheckCircle2 className="size-3.5 shrink-0" />
                <span className="wrap-anywhere">
                  {t(
                    'components.integrations.linear.claudeWorks',
                    'Connected to {{workspace}} through Claude Code.',
                    { workspace: workspace?.organizationName ?? 'Linear' }
                  )}
                </span>
              </span>
            ) : (
              <span className="flex items-start gap-1.5 text-destructive">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                <span className="wrap-anywhere">{claudeCheck.error}</span>
              </span>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={claudeCheck.state === 'checking'}
            onClick={claudeCheck.again}
          >
            {t('components.integrations.linear.checkAgain', 'Check again')}
          </Button>
          {workspace ? (
            <Button variant="outline" size="sm" onClick={() => onDisconnect(workspace.id)}>
              {t('components.integrations.linear.disconnect', 'Disconnect')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
