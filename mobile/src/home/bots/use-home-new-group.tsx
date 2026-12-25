import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { useRouter } from 'expo-router'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { canCreateBotGroup } from '../../bots/bot-group-menu-actions'
import { botGroupRouteHref } from '../../bots/bot-group-room-host'
import { readHostBots } from '../../bots/core/host-bots-read'
import type { PhoneBot } from '../../bots/core/host-bots-operations'
import { MobileBotGroupMembers } from '../../bots/MobileBotGroupMembers'
import { botPlaceClient } from '../../bots/chats/use-open-bot-home'
import { PickerModal } from '../../components/sheets/PickerModal'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { hostEndpointLabel } from '../../transport/hosts/host-endpoint-label'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HomeBots } from './home-bot-rows'

type GroupHostCandidate = {
  key: string
  pairedHostId: string
  executionHost: ExecutionHostId
  label: string
  subtitle: string
}

/** Connected computers (paired or relayed) that make group rooms (`canCreateBotGroup`), from a live read. */
function groupHostCandidates(
  t: Translate,
  input: {
    hosts: readonly HostProfile[]
    bots: Pick<HomeBots, 'computers' | 'labels'>
    hostStates: Readonly<Record<string, ConnectionState>>
  }
): GroupHostCandidate[] {
  const hostById = new Map(input.hosts.map((host) => [host.id, host]))
  const candidates: GroupHostCandidate[] = []
  for (const computer of input.bots.computers) {
    if (computer.mode !== 'live' || input.hostStates[computer.pairedHostId] !== 'connected') {
      continue
    }
    if (
      computer.answer.kind !== 'bots' ||
      !computer.answer.enabled ||
      !canCreateBotGroup({
        takesGroups: computer.answer.takesGroups === true,
        botCount: computer.answer.bots.length
      })
    ) {
      continue
    }
    const host = hostById.get(computer.pairedHostId)
    if (!host) {
      continue
    }
    const own = computer.executionHost === LOCAL_EXECUTION_HOST_ID
    candidates.push({
      key: computer.key,
      pairedHostId: computer.pairedHostId,
      executionHost: computer.executionHost,
      label: input.bots.labels.get(computer.key) || host.name,
      subtitle: own ? hostEndpointLabel(host.endpoint, t) : host.name
    })
  }
  // Disambiguate colliding label+subtitle rows (same-named pairings or same-named servers under one desktop).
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
    const suffix =
      candidate.executionHost === LOCAL_EXECUTION_HOST_ID
        ? candidate.pairedHostId
        : candidate.executionHost
    return { ...candidate, subtitle: `${candidate.subtitle} · ${suffix}` }
  })
}

/** Home's New group: the computer's members sheet, after asking which computer when several make rooms. */
export function useHomeNewGroup(input: {
  hosts: readonly HostProfile[]
  bots: Pick<HomeBots, 'computers' | 'labels'>
  hostStates: Readonly<Record<string, ConnectionState>>
  clientOf: (hostId: string) => RpcClient | null
  router: ReturnType<typeof useRouter>
  /** The Bots tab is showing; leaving it drops a roster read still on its way. */
  active: boolean
}): { available: boolean; start: () => void; sheets: ReactNode } {
  const t = useMobileTranslation()
  const candidates = groupHostCandidates(t, input)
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
  const [editing, setEditing] = useState<{
    candidate: GroupHostCandidate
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
  const open = (candidateKey: string) => {
    const candidate = candidates.find((entry) => entry.key === candidateKey)
    const paired = candidate ? input.clientOf(candidate.pairedHostId) : null
    if (!candidate || !paired || !active.current) {
      return
    }
    const client = botPlaceClient(paired, candidate)
    const ticket = ++opening.current
    void readHostBots(client, candidate.key).then((read) => {
      if (read.kind === 'bots' && ticket === opening.current) {
        setEditing({ candidate, client, bots: read.bots })
      }
    })
  }
  const start = () => {
    if (candidates.length === 1 && candidates[0]) {
      open(candidates[0].key)
    } else if (candidates.length > 1) {
      pendingKey.current = null
      setOffer({ keys: candidates.map((candidate) => candidate.key), open: true })
    }
  }
  const sheets = (
    <>
      <PickerModal
        title={t('home.bots.newGroupOn', 'New group on')}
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
      {editing ? (
        <MobileBotGroupMembers
          place={editing.candidate}
          bots={editing.bots}
          client={editing.client}
          hostName={editing.candidate.label}
          onClose={() => setEditing(null)}
          onSaved={(group) => {
            const { pairedHostId, executionHost } = editing.candidate
            setEditing(null)
            input.router.push(botGroupRouteHref(pairedHostId, group.id, executionHost))
          }}
        />
      ) : null}
    </>
  )
  return {
    available: candidates.length > 0,
    start,
    sheets
  }
}
