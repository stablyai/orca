import { useEffect, useMemo } from 'react'
import { toast } from 'sonner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { describeServerTooOld } from '@/runtime/hosts/display/runtime-host-copy'
import { runtimeServerLabel } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { EXECUTION_HOST_LABEL_FIELDS } from '@/runtime/hosts/display/execution-host-display-label'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  isOldServerUpdatableFromHere,
  isRuntimeServerTooOld
} from '#shared/execution-host/runtime-execution-host-health'
import { isListedRemoteServer } from '#shared/remote-runtime/host-catalog/runtime-environments'

export type OutdatedServer = readonly [id: string, name: string, updatableFromHere: boolean]

export function useOutdatedServers(): readonly OutdatedServer[] {
  // As text, so an unchanged list never wakes its readers.
  const servers = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    JSON.stringify(
      state.runtimeEnvironments
        .filter(isListedRemoteServer)
        .filter(({ id }) => isRuntimeServerTooOld(state.runtimeStatusByEnvironmentId.get(id)))
        .map(({ id }): OutdatedServer => [
          id,
          runtimeServerLabel(id),
          isOldServerUpdatableFromHere(state.runtimeStatusByEnvironmentId.get(id))
        ])
    )
  )
  return useMemo(() => JSON.parse(servers), [servers])
}

/** Each server announced, and whether its notice offered the update window. */
const announced = new Map<string, boolean>()
const toastId = (environmentId: string): string => `outdated-server-${environmentId}`

/** The update window updates the server, or shows how where this app can't. */
export function updateOldServerAction(t: Translate): { label: string; onClick: () => void } {
  return {
    label: t('auto.components.settings.PluginManagerRows.reviewUpdate', 'Review update'),
    onClick: () => appStoreActions.setRemoteServerUpdateDialogOpen(true)
  }
}

export function showOutdatedServerNotice(
  [id, name, updatableFromHere]: OutdatedServer,
  t: Translate
): void {
  announced.set(id, updatableFromHere)
  toast.warning(
    t('resourceManager.serverNeedsUpdateTitle', '{{host}} needs an update', { host: name }),
    {
      id: toastId(id),
      description: describeServerTooOld(name, t, updatableFromHere),
      duration: Infinity,
      action: updatableFromHere ? updateOldServerAction(t) : undefined
    }
  )
}

/** The main window says it once per server and app start; every window closes the warnings it shows. */
export function useOutdatedServerNotice(): void {
  const t = useTranslate()
  const servers = useOutdatedServers()
  useEffect(() => {
    for (const server of isMainWindow() ? servers : []) {
      const [id, , updatableFromHere] = server
      // Its updater can start after the first notice.
      if (!announced.has(id) || (updatableFromHere && !announced.get(id))) {
        showOutdatedServerNotice(server, t)
      }
    }
    for (const id of announced.keys()) {
      if (!servers.some(([outdated]) => outdated === id)) {
        toast.dismiss(toastId(id))
      }
    }
  }, [servers, t])
}
