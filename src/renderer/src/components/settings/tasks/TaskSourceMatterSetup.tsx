/** Local patch (item 188): Matter task-source setup step (base URL + PAT, token stored via host secrets). */
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { matterTestConnection, matterClear } from '@/runtime/matter/runtime-matter-client'
import { toast } from 'sonner'
import { TaskSourceShowInTasksStep } from './TaskSourceShowInTasksStep'
import { TaskSourceStepRow } from './TaskSourceStepRow'
import { getConnectStepState, type ConnectStepProps } from './task-source-setup-state'

type MatterSetupProps = ConnectStepProps & {
  baseUrl: string
  connected: boolean
  onOpenIntegrations: () => void
  onChanged: () => void
}

type MatterConnectOutcome = { ok: true } | { ok: false; error: string }

async function connectMatter(
  baseUrl: string,
  previousBaseUrl: string,
  token: string,
  updateSettings: typeof appStoreActions.updateSettings
): Promise<MatterConnectOutcome> {
  try {
    if (baseUrl.trim() !== previousBaseUrl) {
      await updateSettings({ matterBaseUrl: baseUrl.trim() })
    }
    const result = await matterTestConnection({ baseUrl: baseUrl.trim(), token })
    return result.ok ? { ok: true } : { ok: false, error: result.error }
  } catch (caught) {
    return { ok: false, error: caught instanceof Error ? caught.message : 'Connection failed.' }
  }
}

async function disconnectMatter(): Promise<MatterConnectOutcome> {
  try {
    await matterClear()
    appStoreActions.invalidateMatterStatus()
    return { ok: true }
  } catch (caught) {
    return { ok: false, error: caught instanceof Error ? caught.message : 'Disconnect failed.' }
  }
}

export function MatterSetupSteps(props: MatterSetupProps): React.JSX.Element {
  const t = useTranslate()
  const updateSettings = appStoreActions.updateSettings
  const [baseUrl, setBaseUrl] = useState(props.baseUrl)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saveAndTest = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    const outcome = await connectMatter(baseUrl, props.baseUrl, token, updateSettings)
    setBusy(false)
    if (!outcome.ok) {
      setError(outcome.error)
      return
    }
    setToken('')
    toast.success(t('taskProviders.matter.connected', 'Connected to Matter'))
    props.onChanged()
  }
  const disconnect = async (): Promise<void> => {
    setBusy(true)
    const outcome = await disconnectMatter()
    setBusy(false)
    if (!outcome.ok) {
      setError(outcome.error)
      return
    }
    toast.success(t('taskProviders.matter.disconnected', 'Disconnected from Matter'))
    props.onChanged()
  }
  return (
    <ol className="divide-y divide-border/50">
      <TaskSourceStepRow
        index={1}
        state={getConnectStepState(props)}
        title={t('taskProviders.matter.connectTitle', 'Connect Matter')}
        description={t(
          'taskProviders.matter.connectDescription',
          'Enter the Matter service URL and a personal access token. The token is stored in Orca’s encrypted credential store.'
        )}
        action={
          <Button
            type="button"
            size="sm"
            variant={props.connected ? 'outline' : 'default'}
            onClick={() => void saveAndTest()}
            disabled={busy}
          >
            {t('taskProviders.matter.connectButton', 'Connect')}
          </Button>
        }
      >
        <div className="mt-2 grid gap-2">
          <Input
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder={t('taskProviders.matter.baseUrlPlaceholder', 'http://matter-host:3211')}
            aria-label={t('taskProviders.matter.baseUrlLabel', 'Matter base URL')}
            spellCheck={false}
          />
          <Input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={t('taskProviders.matter.tokenPlaceholder', 'Personal access token')}
            aria-label={t('taskProviders.matter.tokenLabel', 'Matter personal access token')}
            spellCheck={false}
          />
          {error ? <p className="text-[11px] text-destructive">{error}</p> : null}
          {props.connected ? (
            <div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => void disconnect()}
                disabled={busy}
              >
                {t('taskProviders.matter.disconnect', 'Disconnect')}
              </Button>
            </div>
          ) : null}
        </div>
      </TaskSourceStepRow>
      <TaskSourceShowInTasksStep
        index={2}
        providerLabel={t('taskProviders.matter.label', 'Matter')}
        visible={props.visible}
        canHide={props.canHide}
        onToggleVisible={props.onToggleVisible}
        description={t(
          'taskProviders.matter.showDescription',
          'Include Matter in the Tasks page source picker and sidebar shortcuts.'
        )}
      />
    </ol>
  )
}
