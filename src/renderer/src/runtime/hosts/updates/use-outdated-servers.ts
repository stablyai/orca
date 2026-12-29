import { useEffect, useMemo } from 'react'
import { toast } from 'sonner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { describeServerTooOld } from '@/runtime/hosts/display/runtime-host-copy'
import { runtimeServerLabel } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { EXECUTION_HOST_LABEL_FIELDS } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { isRuntimeServerTooOld } from '#shared/execution-host/runtime-execution-host-health'
import { isListedRemoteServer } from '#shared/remote-runtime/host-catalog/runtime-environments'

type OutdatedServer = readonly [id: string, name: string]

export function useOutdatedServers(): readonly OutdatedServer[] {
  // As text, so an unchanged list never wakes its readers.
  const servers = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    JSON.stringify(
      state.runtimeEnvironments
        .filter(isListedRemoteServer)
        .filter(({ id }) => isRuntimeServerTooOld(state.runtimeStatusByEnvironmentId.get(id)))
        .map(({ id }): OutdatedServer => [id, runtimeServerLabel(id)])
    )
  )
  return useMemo(() => JSON.parse(servers), [servers])
}

const announced = new Set<string>()
const toastId = (environmentId: string): string => `outdated-server-${environmentId}`

export function showOutdatedServerNotice(id: string, name: string, t: Translate): void {
  announced.add(id)
  toast.warning(
    t('resourceManager.serverNeedsUpdateTitle', '{{host}} needs an update', { host: name }),
    { id: toastId(id), description: describeServerTooOld(name, t), duration: Infinity }
  )
}

/** Says it once per server and app start; the status bar keeps saying it. */
export function useOutdatedServerNotice(): void {
  const t = useTranslate()
  const servers = useOutdatedServers()
  useEffect(() => {
    if (!isMainWindow()) {
      return
    }
    for (const [id, name] of servers.filter(([outdated]) => !announced.has(outdated))) {
      showOutdatedServerNotice(id, name, t)
    }
    for (const id of announced) {
      if (!servers.some(([outdated]) => outdated === id)) {
        toast.dismiss(toastId(id))
      }
    }
  }, [servers, t])
}
