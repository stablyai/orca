import { boundHostList } from '@/components/host-picker/bounded-host-list'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { androidProjectContext } from '@/lib/simulator/runtime/paired-android-project'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function AndroidDeviceAccessRequests({
  worktreeId,
  hostId
}: {
  worktreeId: string
  hostId?: string
}) {
  const [query, setQuery] = useState('')
  const environments = useAppStoreKey('runtimeEnvironments')
  const hosts = hostId ? environments.filter((h) => h.id === hostId) : environments
  const t = useTranslate()
  const pending = useRef(new Set<string>())
  const [requested, setRequested] = useState<string[]>([])
  const { shown, hiddenCount } = boundHostList(
    hosts.map((h) => ({ id: h.id, label: h.name })),
    { query }
  )
  if (!hosts.length) {
    return null
  }
  async function request(id: string) {
    if (pending.current.has(id)) {
      return
    }
    pending.current.add(id)
    try {
      await callRuntimeRpc(
        { kind: 'environment', environmentId: id },
        'emulator.requestProjectAccess',
        androidProjectContext(worktreeId)
      )
      setRequested((current) => [...current, id])
      toast.success(
        t(
          'emulator.project.requestSent',
          'Request sent. The device owner can approve this workspace in Remote Orca servers settings.'
        )
      )
    } catch (error) {
      pending.current.delete(id)
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">
        {t('emulator.project.requestHeading', 'Workspace access')}
      </h4>
      {hosts.length > 1 && (
        <Input
          aria-label={t('emulator.project.hostFilter', 'Filter paired hosts')}
          placeholder={t('emulator.project.hostFilter', 'Filter paired hosts')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {shown.map((h) => (
        <Button
          key={h.id}
          variant="outline"
          size="sm"
          disabled={requested.includes(h.id)}
          onClick={() => void request(h.id)}
        >
          {requested.includes(h.id)
            ? t('emulator.project.requested', 'Requested from {{host}}', { host: h.label })
            : t('emulator.project.request', 'Request device access from {{host}}', {
                host: h.label
              })}
        </Button>
      ))}
      <HostListOverflowNote hiddenCount={hiddenCount} />
    </div>
  )
}
