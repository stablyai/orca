import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useTranslate } from '@/i18n/use-translate'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { SpaceReclaimHostOption } from './space-reclaim-host-header'

/** This computer first, then every paired server, as Space can scan them. */
export function useSpaceReclaimHosts(): SpaceReclaimHostOption[] {
  const t = useTranslate()
  const environments = useAppStoreFields(
    ['runtimeEnvironments'],
    useShallow((s) => s.runtimeEnvironments.map((env) => `${env.id}\0${env.name}`))
  )
  return useMemo(
    () => [
      {
        id: LOCAL_EXECUTION_HOST_ID,
        name: t('statusBar.hostUsage.thisComputer', 'This computer')
      },
      ...environments.map((entry) => {
        const [id, name] = entry.split('\0')
        return { id: toRuntimeExecutionHostId(id), name }
      })
    ],
    [environments, t]
  )
}
