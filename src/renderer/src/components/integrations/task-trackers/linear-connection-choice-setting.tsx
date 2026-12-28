import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AlertCircle, CheckCircle2, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsSegmentedControl'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { errorMessage } from '#shared/errors/error-message'
import {
  linearStatusConnection,
  type LinearConnectionChoice
} from '#shared/linear/connection-choice'
import type { LinearCardConnection } from './integration-card-connection'

type CheckResult = { state: 'checking' | 'ok' | 'error'; error?: string }

export type ClaudeLinearCheck = CheckResult & { again: () => void }

/** Checks the saved workspace by itself, but connects only when the user clicks. */
export function useClaudeLinearCheck(connection: LinearCardConnection): {
  claudeCheck: ClaudeLinearCheck | null
  connectViaClaude: () => void
} {
  const { status, hostKey, checking, writeBlockedNote } = connection
  const picked = status.connectionChoice === 'claude' && !checking && writeBlockedNote === null
  const workspaceId = status.workspaces?.[0]?.id
  const [result, setResult] = useState<CheckResult | null>(null)
  const latest = useRef(0)

  const run = async (check: () => Promise<{ ok: boolean; error?: string }>): Promise<void> => {
    const ticket = ++latest.current
    setResult({ state: 'checking' })
    const answer = await check()
    if (ticket === latest.current) {
      setResult(
        answer.ok ? { state: 'ok' } : { state: 'error', error: taskProviderErrorMessage(answer) }
      )
    }
  }
  const test = useRef((_workspaceId: string) => {})
  useEffect(() => {
    test.current = (id) => void run(() => connection.test(id))
  })
  useEffect(() => {
    if (!picked) {
      return
    }
    if (workspaceId) {
      test.current(workspaceId)
    }
    const tickets = latest
    return () => {
      tickets.current += 1
      setResult(null)
    }
  }, [picked, hostKey, workspaceId])

  const connectViaClaude = (): void => void run(connection.connectViaClaude)
  if (!picked) {
    return { claudeCheck: null, connectViaClaude }
  }
  if (workspaceId) {
    const again = (): void => test.current(workspaceId)
    return { claudeCheck: { ...(result ?? { state: 'checking' }), again }, connectViaClaude }
  }
  const unconnected: CheckResult =
    result && result.state !== 'ok'
      ? result
      : {
          state: 'error',
          error: taskProviderErrorMessage({ errorCode: 'linear.notConnected' })
        }
  return { claudeCheck: { ...unconnected, again: connectViaClaude }, connectViaClaude }
}

export function LinearConnectionChoiceSetting({
  connection,
  claudeCheck,
  onConnectViaClaude,
  onDisconnect
}: {
  connection: LinearCardConnection
  claudeCheck: ClaudeLinearCheck | null
  onConnectViaClaude: () => void
  onDisconnect: (workspaceId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const mountedRef = useMountedRef()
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
    try {
      const chosen = await connection.choose(choice)
      // Unmounted means the card now shows another host.
      if (choice === 'claude' && !chosen.workspaces?.length && mountedRef.current) {
        onConnectViaClaude()
      }
    } catch (error) {
      toast.error(
        t('components.integrations.linear.choiceFailed', "Couldn't change the Linear connection."),
        { description: errorMessage(error) }
      )
    }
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
            {workspace
              ? t('components.integrations.linear.checkAgain', 'Check again')
              : t('components.integrations.linear.connect', 'Connect')}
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
