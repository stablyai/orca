import { useEffect, useState } from 'react'
import { Package } from 'lucide-react-native'
import { loadHosts } from '../host-catalog/host-store'
import {
  useMobileWebBundleProbe,
  type MobileWebBundleProbeState
} from './use-mobile-web-bundle-probe'
import type { HostProfile } from '../host-catalog/host-profile'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ListRow as DetailListRow } from '../components/list/ListGroup'
import { SettingsSection } from '../settings/settings-screen-frame'
import { Button } from '../ui/components/Button'
import { ListRow } from '../ui/components/ListRow'
import { Text } from '../ui/components/Text'
import { View } from '../ui/primitives'

function buttonLabel(
  state: MobileWebBundleProbeState,
  awaitingHost: boolean,
  t: Translate
): string {
  if (state.status !== 'running') {
    return t('diagnostics.mobileWebBundleProbeRow.fetchBundle', 'Fetch mobile web bundle')
  }
  return awaitingHost
    ? t('diagnostics.mobileWebBundleProbeRow.connecting', 'Connecting…')
    : t('diagnostics.mobileWebBundleProbeRow.fetching', 'Fetching bundle…')
}

function ProbeLine({ label, detail, failed }: { label: string; detail: string; failed?: boolean }) {
  return failed === true ? (
    // The old row: the failure detail wraps under the title, which Paper's ListRow can't.
    <DetailListRow
      title={label}
      detail={
        <Text variant="caption" tone="danger">
          {detail}
        </Text>
      }
    />
  ) : (
    <ListRow title={label} value={detail} />
  )
}

function ProbeResult({ state, hostName }: { state: MobileWebBundleProbeState; hostName: string }) {
  const t = useMobileTranslation()
  if (state.status === 'idle' || state.status === 'running') {
    return null
  }
  if (state.status === 'failed') {
    return (
      <SettingsSection>
        <ProbeLine
          key="bundle"
          label={t('diagnostics.mobileWebBundleProbeRow.bundle', 'Bundle')}
          detail={state.detail}
          failed
        />
      </SettingsSection>
    )
  }
  return (
    <SettingsSection>
      <ProbeLine
        key="host"
        label={t('diagnostics.mobileWebBundleProbeRow.host', 'Host')}
        detail={hostName}
      />
      <ProbeLine
        key="build"
        label={t('diagnostics.mobileWebBundleProbeRow.build', 'Build')}
        detail={state.buildId.slice(0, 12)}
      />
      <ProbeLine
        key="assets"
        label={t('diagnostics.mobileWebBundleProbeRow.assets', 'Assets')}
        detail={`${state.assetCount}`}
      />
      <ProbeLine
        key="bytes"
        label={t('diagnostics.mobileWebBundleProbeRow.bytes', 'Bytes')}
        detail={`${state.totalBytes}`}
      />
      <ProbeLine
        key="elapsed"
        label={t('diagnostics.mobileWebBundleProbeRow.elapsed', 'Elapsed')}
        detail={t('diagnostics.mobileWebBundleProbeRow.elapsedMilliseconds', '{{elapsedMs}} ms', {
          elapsedMs: state.elapsedMs
        })}
      />
    </SettingsSection>
  )
}

// Dev-only end-to-end bundle fetch; troubleshoot.tsx gates this behind __DEV__. It neither caches nor renders the bundle.
// Troubleshoot has no selected host, so probe the first paired host and name it explicitly.
export function MobileWebBundleProbeRow() {
  const t = useMobileTranslation()
  const [hosts, setHosts] = useState<readonly HostProfile[]>([])
  useEffect(() => {
    let stale = false
    void loadHosts().then((loaded) => {
      if (!stale) {
        setHosts(loaded)
      }
    })
    return () => {
      stale = true
    }
  }, [])
  const host = hosts[0] ?? null
  const { state, run, awaitingHost } = useMobileWebBundleProbe(host?.id ?? null)

  return (
    <View className="pt-6">
      <Button
        label={buttonLabel(state, awaitingHost, t)}
        variant="secondary"
        size="lg"
        icon={Package}
        loading={state.status === 'running'}
        testID="mobile-web-bundle-probe"
        onPress={run}
      />
      <ProbeResult
        state={state}
        hostName={
          host?.name ?? t('diagnostics.mobileWebBundleProbeRow.unknownHost', 'unknown host')
        }
      />
    </View>
  )
}
