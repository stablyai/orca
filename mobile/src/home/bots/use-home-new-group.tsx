import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { useRouter } from 'expo-router'
import { hostBotsKey, readHostBots } from '../../bots/host-bots-read'
import type { PhoneBot } from '../../bots/host-bots-operations'
import { MobileBotGroupMembers } from '../../bots/MobileBotGroupMembers'
import { PickerModal } from '../../components/sheets/PickerModal'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useConnectedHostPicker } from '../../host-catalog/selection/use-connected-host-picker'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HomeComputerBots } from './home-bots-query'

/** A connected computer that answered its rooms and has two bots of its own: a room needs two to talk. */
function makesGroups(
  host: HostProfile,
  state: ConnectionState | undefined,
  read: HomeComputerBots | undefined
): boolean {
  if (state !== 'connected' || !read || read.groups === null) {
    return false
  }
  const own = read.answers.find((entry) => entry.key === hostBotsKey(host.id))?.answer
  return own?.kind === 'bots' && own.enabled && own.bots.length >= 2
}

/** Home's New group: the computer's members sheet, after asking which computer when several make rooms. */
export function useHomeNewGroup(input: {
  hosts: readonly HostProfile[]
  hostStates: Readonly<Record<string, ConnectionState>>
  botsByHost: Readonly<Record<string, HomeComputerBots | undefined>>
  clientOf: (hostId: string) => RpcClient | null
  router: ReturnType<typeof useRouter>
  /** The Bots tab is showing; leaving it drops a roster read still on its way. */
  active: boolean
}): { available: boolean; start: () => void; sheets: ReactNode } {
  const t = useMobileTranslation()
  const computers = input.hosts.filter((host) =>
    makesGroups(host, input.hostStates[host.id], input.botsByHost[host.id])
  )
  // The shared picker closes itself when a computer it offers stops qualifying.
  const picker = useConnectedHostPicker(computers)
  const [editing, setEditing] = useState<{
    host: HostProfile
    client: RpcClient
    bots: PhoneBot[]
  } | null>(null)
  // Each open's ticket; a newer open, or leaving the tab, voids the read before it.
  const opening = useRef(0)
  const active = useRef(input.active)
  useEffect(() => {
    active.current = input.active
    if (!input.active) {
      opening.current += 1
    }
  }, [input.active])
  // The members sheet picks from the computer's full roster, read only when it opens.
  const open = (hostId: string) => {
    const host = computers.find((candidate) => candidate.id === hostId)
    const client = input.clientOf(hostId)
    if (!host || !client || !active.current) {
      return
    }
    const ticket = ++opening.current
    void readHostBots(client, hostBotsKey(hostId)).then((read) => {
      if (read.kind === 'bots' && ticket === opening.current) {
        setEditing({ host, client, bots: read.bots })
      }
    })
  }
  const sheets = (
    <>
      <PickerModal title={t('home.bots.newGroupOn', 'New group on')} {...picker.pickerProps} />
      {editing ? (
        <MobileBotGroupMembers
          bots={editing.bots}
          client={editing.client}
          hostName={editing.host.name}
          onClose={() => setEditing(null)}
          onSaved={(group) => {
            const hostId = editing.host.id
            setEditing(null)
            input.router.push(
              `/h/${encodeURIComponent(hostId)}/group/${encodeURIComponent(group.id)}`
            )
          }}
        />
      ) : null}
    </>
  )
  return {
    available: computers.length > 0,
    start: () => picker.pickHost(open),
    sheets
  }
}
