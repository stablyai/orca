import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { BotFolderMirror } from '../../../../src/shared/bots/folders/bot-folder-mirror'
import { mobileBotAvatarSource, type MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { PickerModal } from '../../components/sheets/PickerModal'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { hostEndpointLabel } from '../../transport/hosts/host-endpoint-label'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeBots } from './home-bot-rows'
import { MobileNewBotFolder, type NewFolderMember } from './MobileNewBotFolder'

type FolderHostCandidate = {
  key: string
  pairedHostId: string
  executionHost: ExecutionHostId
  label: string
  subtitle: string
  folders?: BotFolderMirror
}

/** Connected computers whose own desktop owns the folders (`executionHost === local`). */
function folderHostCandidates(
  t: Translate,
  input: {
    hosts: readonly HostProfile[]
    bots: Pick<HomeBots, 'computers' | 'labels'>
    hostStates: Readonly<Record<string, ConnectionState>>
  }
): FolderHostCandidate[] {
  const hostById = new Map(input.hosts.map((host) => [host.id, host]))
  const candidates: FolderHostCandidate[] = []
  for (const computer of input.bots.computers) {
    if (
      computer.executionHost !== LOCAL_EXECUTION_HOST_ID ||
      computer.mode !== 'live' ||
      input.hostStates[computer.pairedHostId] !== 'connected' ||
      computer.answer.kind !== 'bots' ||
      !computer.answer.enabled
    ) {
      continue
    }
    const host = hostById.get(computer.pairedHostId)
    if (!host) {
      continue
    }
    candidates.push({
      key: computer.key,
      pairedHostId: computer.pairedHostId,
      executionHost: computer.executionHost,
      label: input.bots.labels.get(computer.key) || host.name,
      subtitle: hostEndpointLabel(host.endpoint, t),
      folders: computer.answer.folders
    })
  }
  const counts = new Map<string, number>()
  for (const candidate of candidates) {
    const id = JSON.stringify([candidate.label, candidate.subtitle])
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return candidates.map((candidate) => {
    const id = JSON.stringify([candidate.label, candidate.subtitle])
    if ((counts.get(id) ?? 0) <= 1) {
      return candidate
    }
    return { ...candidate, subtitle: `${candidate.subtitle} · ${candidate.pairedHostId}` }
  })
}

function membersOn(rows: readonly HomeBotRow[], computerKey: string): NewFolderMember[] {
  const members: NewFolderMember[] = []
  for (const row of rows) {
    if (row.offline || row.computerKey !== computerKey) {
      continue
    }
    if (row.kind === 'bot') {
      members.push({
        key: `${LOCAL_EXECUTION_HOST_ID}/${row.bot.id}`,
        name: row.title,
        kind: 'bot',
        avatar: mobileBotAvatarSource(row.bot, row.computerKey)
      })
    } else if (row.kind === 'group') {
      const avatar: MobileBotAvatarSource | undefined = row.faces[0]?.avatar
      members.push({
        key: `${LOCAL_EXECUTION_HOST_ID}/${row.group.id}`,
        name: row.title,
        kind: 'group',
        ...(avatar ? { avatar } : {})
      })
    }
  }
  return members
}

/** Home's New folder: this computer's folder sheet, after asking which computer when several are connected. */
export function useHomeNewFolder(input: {
  hosts: readonly HostProfile[]
  bots: Pick<HomeBots, 'computers' | 'labels'>
  hostStates: Readonly<Record<string, ConnectionState>>
  rows: readonly HomeBotRow[]
  clientOf: (hostId: string) => RpcClient | null
  active: boolean
}): { available: boolean; start: () => void; sheets: ReactNode } {
  const t = useMobileTranslation()
  const candidates = folderHostCandidates(t, input)
  const [offer, setOffer] = useState<{ keys: readonly string[]; open: boolean }>({
    keys: [],
    open: false
  })
  const pendingKey = useRef<string | null>(null)
  const offered = candidates.filter((candidate) => offer.keys.includes(candidate.key))
  const pickerVisible = offer.open && offered.length === offer.keys.length
  if (offer.open && !pickerVisible) {
    setOffer({ ...offer, open: false })
  }
  const [editing, setEditing] = useState<FolderHostCandidate | null>(null)
  const active = useRef(input.active)
  useEffect(() => {
    active.current = input.active
    if (!input.active) {
      setEditing(null)
      setOffer((previous) => ({ ...previous, open: false }))
    }
  }, [input.active])
  const open = (candidateKey: string) => {
    const candidate = candidates.find((entry) => entry.key === candidateKey)
    if (!candidate || !input.clientOf(candidate.pairedHostId) || !active.current) {
      return
    }
    setEditing(candidate)
  }
  const start = () => {
    if (candidates.length === 1 && candidates[0]) {
      open(candidates[0].key)
    } else if (candidates.length > 1) {
      pendingKey.current = null
      setOffer({ keys: candidates.map((candidate) => candidate.key), open: true })
    }
  }
  const editingClient = editing ? input.clientOf(editing.pairedHostId) : null
  const sheets = (
    <>
      <PickerModal
        title={t('home.bots.newFolderOn', 'New folder on')}
        visible={pickerVisible}
        options={offered.map((candidate) => ({
          value: candidate.key,
          label: candidate.label,
          subtitle: candidate.subtitle
        }))}
        selected=""
        onSelect={(key) => {
          pendingKey.current = key
          setOffer((previous) => ({ ...previous, open: false }))
        }}
        onClose={() => setOffer((previous) => ({ ...previous, open: false }))}
        onAfterClose={() => {
          setOffer((previous) => ({ ...previous, open: false }))
          const picked = pendingKey.current
          pendingKey.current = null
          if (picked && candidates.some((candidate) => candidate.key === picked)) {
            open(picked)
          }
        }}
      />
      {editing && editingClient ? (
        <MobileNewBotFolder
          client={editingClient}
          computerKey={editing.key}
          folders={
            candidates.find((candidate) => candidate.key === editing.key)?.folders ??
            editing.folders
          }
          members={membersOn(input.rows, editing.key)}
          connected={() =>
            input.hostStates[editing.pairedHostId] === 'connected' &&
            active.current &&
            input.clientOf(editing.pairedHostId)?.getState?.() === 'connected'
          }
          onClose={() => setEditing(null)}
          onCreated={() => setEditing(null)}
        />
      ) : null}
    </>
  )
  return { available: candidates.length > 0, start, sheets }
}
