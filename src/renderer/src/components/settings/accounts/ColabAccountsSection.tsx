import { useCallback, useEffect, useState } from 'react'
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
    } finally {
      setBusy(false)
    }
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
    <SettingsGroup id="accounts-colab" title="Google Colab">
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
              Accounts
            </TabsTrigger>
            <TabsTrigger value="runs" disabled={busy}>
              Runs
            </TabsTrigger>
          </TabsList>
          <TabsContent value="accounts" className="space-y-3">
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
                    Refresh credits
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
                    Forget profile
                  </Button>
                </div>
                {usage[a.id] ? (
                  <p className="text-xs text-muted-foreground">
                    {usage[a.id].balance} CU remaining · {usage[a.id].unitsPerHour} CU/hour across{' '}
                    {usage[a.id].runtimes} active{' '}
                    {usage[a.id].runtimes === 1 ? 'runtime' : 'runtimes'} ·{' '}
                    {new Date(usage[a.id].checkedAt).toLocaleTimeString()}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">No credit reading available yet.</p>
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
                  Account label
                  <Input
                    required
                    maxLength={80}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="University"
                  />
                </label>
                <label className="grid gap-1 text-sm">
                  Google user ADC file on this host
                  <Input
                    required
                    value={file}
                    onChange={(e) => setFile(e.target.value)}
                    placeholder="Absolute path to credentials file"
                  />
                </label>
                <div className="flex gap-2">
                  <Button size="sm" disabled={busy} type="submit">
                    Verify and save
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => setAdding(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setAdding(true)}>
                Add Colab account
              </Button>
            )}
          </TabsContent>
          <TabsContent value="runs" className="space-y-2">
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
                <SelectTrigger aria-label="Filter runs by workspace">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All workspaces</SelectItem>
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
                Refresh runs
              </Button>
            </div>
            {runs.length === 0 && !busy && (
              <p className="text-sm text-muted-foreground">No recorded Colab runs on this host.</p>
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
                  <span className="font-medium">{r.scripts.join(' → ')}</span> · {r.phase}
                  <span className="block text-xs text-muted-foreground">
                    {r.email} · {r.hardware} · {new Date(r.startedAt).toLocaleString()} ·{' '}
                    {r.workspace}
                  </span>
                </button>
              ))}
            {selected && (
              <div className="space-y-2 rounded-md border border-border p-3 text-sm">
                <p className="font-medium">Run {selected.id}</p>
                {selected.log && (
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">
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
                            setMetric(await call({ action: 'result', id: selected.id, file: name }))
                          })
                        }
                      >
                        Read metrics
                      </Button>
                    )}
                  </div>
                ))}
                {metric && (
                  <div>
                    <p>
                      {metric.file} · {metric.source}
                    </p>
                    <pre className="max-h-48 overflow-auto text-xs">
                      {JSON.stringify(metric.value, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </TabsContent>
        </Tabs>
        {busy && (
          <p role="status" className="text-xs text-muted-foreground">
            Loading Colab data…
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
