import { useCallback, useEffect, useState } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ColabAccount, ColabUsage } from '../../../../../shared/colab/accounts'
import type { ColabRun, RunDetail, MetricResult } from '../../../../../shared/colab/history'

export function ColabAccountsSection({ owner }: { owner: RuntimeClientTarget }) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [accounts, setAccounts] = useState<ColabAccount[]>([])
  const [usage, setUsage] = useState<Record<string, ColabUsage>>({})
  const [label, setLabel] = useState('')
  const [file, setFile] = useState('')
  const [adding, setAdding] = useState(false)
  const [runs, setRuns] = useState<ColabRun[]>([])
  const [workspace, setWorkspace] = useState('')
  const [selected, setSelected] = useState<RunDetail>()
  const [metric, setMetric] = useState<MetricResult>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const phaseLabels = {
    provisioning: t('colabSettings.provisioning', 'Provisioning'),
    uploading: t('colabSettings.uploading', 'Uploading'),
    training: t('colabSettings.training', 'Training'),
    evaluating: t('colabSettings.evaluating', 'Evaluating'),
    downloading: t('colabSettings.downloading', 'Downloading'),
    releasing: t('colabSettings.releasing', 'Releasing'),
    completed: t('colabSettings.completed', 'Completed'),
    stopped: t('colabSettings.stopped', 'Stopped'),
    interrupted: t('colabSettings.interrupted', 'Interrupted')
  }
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  const call = useCallback(
    <T,>(params: Record<string, unknown>) =>
      callRuntimeRpc<T>(
        environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
        'accounts.colab',
        params,
        { timeoutMs: 60000 }
      ),
    [environmentId]
  )
  useEffect(() => {
    let active = true
    void call<ColabAccount[]>({ action: 'accounts' }).then(
      (value) => {
        if (active) {
          setAccounts(value)
          setBusy(false)
          for (const account of value) {
            void call<ColabUsage>({ action: 'usage', id: account.id }).then(
              (reading) => {
                if (active) {
                  setUsage((prior) =>
                    prior[account.id] ? prior : { ...prior, [account.id]: reading }
                  )
                }
              },
              () => {
                /* A manual refresh reports the provider error. */
              }
            )
          }
        }
      },
      (err) => {
        if (active) {
          setError(String(err))
          setBusy(false)
        }
      }
    )
    return () => {
      active = false
    }
  }, [call])
  async function perform(task: () => Promise<void>) {
    setError('')
    setBusy(true)
    try {
      await task()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    setBusy(false)
  }
  async function refreshUsage(id: string) {
    const value = await call<ColabUsage>({ action: 'usage', id })
    setUsage((previous) => ({ ...previous, [id]: value }))
  }
  async function refreshRuns() {
    setRuns(await call<ColabRun[]>({ action: 'runs' }))
    if (selected) {
      setSelected(await call<RunDetail>({ action: 'status', id: selected.id }))
    }
  }
  return (
    <SettingsGroup id="accounts-colab" title={t('colabSettings.title', 'Google Colab')}>
      <div className="space-y-3 py-3">
        <Tabs
          defaultValue="accounts"
          onValueChange={(value) => {
            if (value === 'runs') {
              void perform(refreshRuns)
            }
          }}
        >
          <TabsList size="sm">
            <TabsTrigger value="accounts" disabled={busy}>
              {t('colabSettings.accounts', 'Accounts')}
            </TabsTrigger>
            <TabsTrigger value="runs" disabled={busy}>
              {t('colabSettings.runs', 'Runs')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="accounts">
            <div className="space-y-3">
              {accounts.map((a) => (
                <div key={a.id} className="space-y-1 border-b border-border py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{a.label}</span>
                    <span className="text-xs text-muted-foreground">{a.email}</span>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busy}
                      onClick={() => void perform(() => refreshUsage(a.id))}
                    >
                      {t('colabSettings.refreshCredits', 'Refresh credits')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await call({ action: 'forget', id: a.id })
                          setAccounts(await call({ action: 'accounts' }))
                          setUsage((prior) => {
                            const next = { ...prior }
                            delete next[a.id]
                            return next
                          })
                        })
                      }
                    >
                      {t('colabSettings.forget', 'Forget profile')}
                    </Button>
                  </div>
                  {usage[a.id] ? (
                    <p className="text-xs text-muted-foreground">
                      {t(
                        'colabSettings.usage',
                        '{{balance}} CU remaining · {{rate}} CU/hour · Active runtimes: {{runtimes}} · {{time}}',
                        {
                          balance: usage[a.id].balance.toLocaleString(locale),
                          rate: usage[a.id].unitsPerHour.toLocaleString(locale),
                          runtimes: usage[a.id].runtimes.toLocaleString(locale),
                          time: new Date(usage[a.id].checkedAt).toLocaleTimeString(locale)
                        }
                      )}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {t('colabSettings.noUsage', 'No credit reading available yet.')}
                    </p>
                  )}
                </div>
              ))}
              {adding ? (
                <form
                  className="grid gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void perform(async () => {
                      const account = await call<ColabAccount>({ action: 'add', label, file })
                      setAccounts(await call({ action: 'accounts' }))
                      setAdding(false)
                      setFile('')
                      setLabel('')
                      await refreshUsage(account.id)
                    })
                  }}
                >
                  <label className="grid gap-1 text-sm">
                    {t('colabSettings.label', 'Account label')}
                    <Input
                      required
                      maxLength={80}
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                      placeholder={t('colabSettings.example', 'University')}
                    />
                  </label>
                  <label className="grid gap-1 text-sm">
                    {t('colabSettings.credentials', 'Google user ADC file on this host')}
                    <Input
                      required
                      value={file}
                      onChange={(e) => setFile(e.target.value)}
                      placeholder={t('colabSettings.path', 'Absolute path to credentials file')}
                    />
                  </label>
                  <div className="flex gap-2">
                    <Button size="sm" disabled={busy} type="submit">
                      {t('colabSettings.verify', 'Verify and save')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => setAdding(false)}
                    >
                      {t('common.cancel', 'Cancel')}
                    </Button>
                  </div>
                </form>
              ) : (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setAdding(true)}>
                  {t('colabSettings.add', 'Add Colab account')}
                </Button>
              )}
            </div>
          </TabsContent>
          <TabsContent value="runs">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Select
                  value={workspace || 'all'}
                  disabled={busy}
                  onValueChange={(v) => {
                    setWorkspace(v === 'all' ? '' : v)
                    setSelected(undefined)
                    setMetric(undefined)
                  }}
                >
                  <SelectTrigger aria-label={t('colabSettings.filter', 'Filter runs by workspace')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('colabSettings.all', 'All workspaces')}</SelectItem>
                    {[...new Set(runs.map((r) => r.workspace))].map((w) => (
                      <SelectItem key={w} value={w}>
                        {w}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void perform(refreshRuns)}
                >
                  {t('colabSettings.refreshRuns', 'Refresh runs')}
                </Button>
              </div>
              {runs.length === 0 && !busy && (
                <p className="text-sm text-muted-foreground">
                  {t('colabSettings.empty', 'No recorded Colab runs on this host.')}
                </p>
              )}
              {runs
                .filter((r) => !workspace || r.workspace === workspace)
                .map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    aria-pressed={selected?.id === r.id}
                    disabled={busy}
                    className="block w-full rounded-md border border-border p-2 text-left text-sm hover:bg-accent"
                    onClick={() =>
                      void perform(async () => {
                        setMetric(undefined)
                        setSelected(await call({ action: 'status', id: r.id }))
                      })
                    }
                  >
                    <span className="font-medium">{r.scripts.join(' → ')}</span> ·{' '}
                    {phaseLabels[r.phase]}
                    <span className="block text-xs text-muted-foreground">
                      {r.email} · {r.hardware} · {new Date(r.startedAt).toLocaleString(locale)} ·{' '}
                      {r.workspace}
                    </span>
                  </button>
                ))}
              {selected && (
                <div className="space-y-2 rounded-md border border-border p-3 text-sm">
                  <p className="font-medium">
                    {t('colabSettings.run', 'Run {{id}}', { id: selected.id })}
                  </p>
                  {selected.log && (
                    <pre className="scrollbar-sleek max-h-48 overflow-auto whitespace-pre-wrap text-xs">
                      {selected.log}
                    </pre>
                  )}
                  {selected.outputs.map((name) => (
                    <div key={name} className="flex flex-wrap items-center gap-2">
                      <span className="break-all">{selected.artifacts[name] ?? name}</span>
                      {name.toLowerCase().endsWith('.json') && (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            void perform(async () => {
                              setMetric(undefined)
                              setMetric(
                                await call({ action: 'result', id: selected.id, file: name })
                              )
                            })
                          }
                        >
                          {t('colabSettings.metrics', 'Read metrics')}
                        </Button>
                      )}
                    </div>
                  ))}
                  {metric && (
                    <div>
                      <p>
                        {metric.file} ·{' '}
                        {metric.source === 'runtime'
                          ? t('colabSettings.runtime', 'Runtime')
                          : t('colabSettings.workspace', 'Workspace')}
                      </p>
                      <pre className="scrollbar-sleek max-h-48 overflow-auto text-xs">
                        {JSON.stringify(metric.value, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          </TabsContent>
        </Tabs>
        {busy && (
          <p role="status" className="text-xs text-muted-foreground">
            {t('colabSettings.loading', 'Loading Colab data…')}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </SettingsGroup>
  )
}
