import { useRef, useState } from 'react'
import { Text } from 'react-native'
import { Trash2 } from 'lucide-react-native'
import { useLocalSearchParams } from 'expo-router'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useHostClient } from '../transport/connection/host-client-hooks'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { FleetHost } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  HOST_REMOVE_BUSY_CODE,
  isRemovableFleetHost
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-removal'
import type { MobileFleetActions } from './use-mobile-fleet-actions'
import { hostRemove } from './fleet-operations'
import { errorMessage } from '../../../src/shared/errors/error-message'

/** The host sheet's "Remove host…", for a host that is not live. */
export function removeHostActions(
  t: ReturnType<typeof useMobileTranslation>,
  host: FleetHost,
  setSheet: MobileFleetActions['setSheet']
) {
  return isRemovableFleetHost(host)
    ? [
        {
          label: t('fleet.removeHost.menu', 'Remove host…'),
          icon: Trash2,
          destructive: true,
          closeBeforePress: true,
          onPress: () => setSheet({ kind: 'removeHost', host })
        }
      ]
    : []
}

type RemovableHost = { environmentId: string; name: string }

type SheetState = {
  host: RemovableHost | null
  force: boolean
  refusal: string | null
  pending: boolean
}

/** Confirms removing a fleet host that is gone. A `host_busy` refusal turns the button into
 *  "Stop its workers and remove"; any other refusal shows under the message. Sent to `client`,
 *  else to the coordinator of the route's `hostId` (the Fleet screen). */
export function MobileRemoveHostSheet({
  host,
  onClose,
  onRemoved,
  client: givenClient
}: {
  host: RemovableHost | null
  onClose(): void
  onRemoved?(environmentId: string): void
  client?: RpcClient | null
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { hostId } = useLocalSearchParams<{ hostId?: string }>()
  const routed = useHostClient(givenClient === undefined ? hostId : undefined)
  const client = givenClient === undefined ? routed.client : givenClient
  const [state, setState] = useState<SheetState>({
    host,
    force: false,
    refusal: null,
    pending: false
  })
  // A new host starts clean; on close the last one stays for the closing slide.
  if (host !== null && host.environmentId !== state.host?.environmentId) {
    setState({ host, force: false, refusal: null, pending: false })
  }
  // ConfirmModal calls onCancel right after onConfirm; skipping that one keeps a refusal readable.
  const confirmedRef = useRef(false)
  const shown = state.host
  const remove = async (): Promise<void> => {
    if (!shown || state.pending) {
      return
    }
    if (!client) {
      setState((s) => ({
        ...s,
        refusal: t('fleet.removeHost.offline', 'Not connected to the coordinator.')
      }))
      return
    }
    setState((s) => ({ ...s, pending: true, refusal: null }))
    try {
      const response = await hostRemove.request(client, {
        host: shown.environmentId,
        ...(state.force ? { force: true } : {})
      })
      if (!response.ok) {
        const busy = response.error.code === HOST_REMOVE_BUSY_CODE
        setState((s) => ({
          ...s,
          pending: false,
          force: s.force || busy,
          refusal: response.error.message
        }))
        return
      }
      hostRemove.interpret(response)
      onRemoved?.(shown.environmentId)
      onClose()
    } catch (error) {
      setState((s) => ({
        ...s,
        pending: false,
        refusal: errorMessage(error)
      }))
    }
  }
  return (
    <ConfirmModal
      visible={host !== null}
      dismissible={!state.pending}
      title={t('fleet.removeHost.title', 'Remove {{name}}?', { name: shown?.name ?? '' })}
      message={[
        t(
          'fleet.removeHost.description',
          'Its history stays in Fleet history. It cannot come back unless you add it again.'
        ),
        state.force && state.refusal === null
          ? t('fleet.removeHost.busy', 'Workers still run there. Removing it stops them.')
          : null
      ]
        .filter((part): part is string => part !== null)
        .join('\n\n')}
      details={state.refusal ? <Text style={styles.refusal}>{state.refusal}</Text> : null}
      confirmLabel={
        state.pending
          ? t('fleet.removeHost.removing', 'Removing…')
          : state.force
            ? t('fleet.removeHost.forceShort', 'Stop and remove')
            : t('fleet.removeHost.confirm', 'Remove host')
      }
      destructive
      onConfirm={() => {
        confirmedRef.current = true
        void remove()
      }}
      onCancel={() => {
        if (confirmedRef.current) {
          confirmedRef.current = false
        } else if (!state.pending) {
          onClose()
        }
      }}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  refusal: {
    ...type.footnote,
    color: colors.statusRed,
    paddingHorizontal: spacing.lg,
    marginTop: spacing.sm
  }
}))
