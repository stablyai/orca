import { boundHostList } from '@/components/host-picker/bounded-host-list'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { androidProjectContext } from '@/lib/simulator/runtime/paired-android-project'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function AndroidDeviceAccessRequests({
  worktreeId,
  query
}: {
  worktreeId: string
  query: string
}) {
  const hosts = useAppStoreKey('runtimeEnvironments')
  const t = useTranslate()
  const pending = useRef(new Set<string>())
  const [requested, setRequested] = useState<string[]>([])
  const { shown, hiddenCount } = boundHostList(
    hosts.map((h) => ({ id: h.id, label: h.name })),
    { query }
  )
  if (!shown.length) {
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
          'Request sent. The device owner can approve this workspace in Mobile Emulator settings.'
        )
      )
    } catch (error) {
      pending.current.delete(id)
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <CommandGroup heading={t('emulator.project.requestHeading', 'Workspace access')}>
      {shown.map((h) => (
        <CommandItem
          key={h.id}
          value={`request-device-access-${h.id}`}
          keywords={[h.label]}
          selection="palette"
          disabled={requested.includes(h.id)}
          onSelect={() => void request(h.id)}
        >
          {requested.includes(h.id)
            ? t('emulator.project.requested', 'Requested from {{host}}', { host: h.label })
            : t('emulator.project.request', 'Request device access from {{host}}', {
                host: h.label
              })}
        </CommandItem>
      ))}
      <HostListOverflowNote hiddenCount={hiddenCount} />
    </CommandGroup>
  )
}
