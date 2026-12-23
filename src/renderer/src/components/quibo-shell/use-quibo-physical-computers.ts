import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { computerSubtitle, computerTransport } from './quibo-computer-connection'
import { LOCAL_ID } from './quibo-fleet-view'
import type { QuiboComputerOption } from './quibo-shell-types'
import { useQuiboComputerConnections } from './use-quibo-computer-connections'

/** This computer first, then every paired one. */
export function useQuiboPhysicalComputers(): QuiboComputerOption[] {
  const t = useTranslate()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const connectionById = useQuiboComputerConnections()
  return useMemo<QuiboComputerOption[]>(() => {
    const list: QuiboComputerOption[] = [
      {
        id: LOCAL_ID,
        label: t('quibo.shell.computers.thisComputer', 'This computer'),
        subtitle: t('quibo.shell.computers.local', 'Local'),
        target: { kind: 'local' },
        online: true,
        connection: 'connected',
        transport: 'local',
        isLocal: true,
        address: null
      }
    ]
    for (const env of runtimeEnvironments ?? []) {
      if (!env?.id) {
        continue
      }
      const { transport, address } = computerTransport(env)
      const connection = connectionById.get(env.id) ?? 'connecting'
      const online = connection === 'connected'
      list.push({
        id: env.id,
        label: env.name || env.id,
        subtitle: computerSubtitle(connection, transport, t),
        target: { kind: 'environment', environmentId: env.id },
        online,
        connection,
        transport,
        isLocal: false,
        address
      })
    }
    return list
  }, [runtimeEnvironments, connectionById, t])
}
