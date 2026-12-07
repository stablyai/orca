import { SafeAreaView } from 'react-native-safe-area-context'
import type { MobileFilePreviewSource } from './mobile-file-preview-request'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { Download } from 'lucide-react-native'
import { MobileStateButton } from '../../components/feedback/MobileStateView'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { BridgeFileSaveTarget } from '../../mobile-web-shell/bridge/native-capabilities/bridge-file-save'
import { useDeviceFileSaver } from '../../platform/file-sharing/file-sharer'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { formatPreviewByteLength } from './mobile-file-preview-response'

const stylesSheet = themedStyleSheet((colors) => ({
  bar: { padding: spacing.md, gap: spacing.sm },
  status: { ...type.emptyBody, color: colors.textSecondary, textAlign: 'center' }
}))

export function MobileWorkspaceSaveAction({ source }: { source: MobileFilePreviewSource | null }) {
  const target = useMemo(() => {
    if (!source) {
      return null
    }
    if (source.source === 'terminalArtifact') {
      const { source: _source, readOnly: _readOnly, ...target } = source
      return target
    }
    return { worktreeId: source.worktreeId, relativePath: source.relativePath }
  }, [source])
  return (
    <SafeAreaView edges={['bottom']}>
      <MobileSaveFileAction target={target} />
    </SafeAreaView>
  )
}

export function MobileAttachmentSaveAction({ path }: { path: string }) {
  const target = useMemo(() => ({ attachmentPath: path }), [path])
  return <MobileSaveFileAction target={target} />
}

export function MobileSaveFileAction({ target }: { target: BridgeFileSaveTarget | null }) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const styles = useThemedStyles(stylesSheet)
  const saver = useDeviceFileSaver()
  const [size, setSize] = useState<number>()
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const pending = useRef<object | null>(null)
  useEffect(() => {
    setSize(undefined)
    setState('idle')
    if (!saver || !target) {
      return
    }
    let current = true
    void saver.size(target).then(
      (value) => {
        if (current) {
          setSize(value)
        }
      },
      () => {}
    )
    return () => {
      current = false
      if (pending.current) {
        pending.current = null
        saver.cancel()
      }
    }
  }, [saver, target])
  if (!saver || !target) {
    return null
  }
  const save = async () => {
    if (pending.current) {
      return
    }
    const job = {}
    pending.current = job
    setState('saving')
    try {
      const saved = await saver.save(target)
      if (pending.current === job) {
        setState(saved ? 'saved' : 'idle')
      }
    } catch {
      if (pending.current === job) {
        setState('failed')
      }
    } finally {
      if (pending.current === job) {
        pending.current = null
      }
    }
  }
  return (
    <View style={styles.bar}>
      {size !== undefined ? (
        <Text style={styles.status}>{formatPreviewByteLength(size, t, locale)}</Text>
      ) : null}
      {state === 'saved' ? (
        <Text accessibilityLiveRegion="polite" style={styles.status}>
          {t('files.fileDeviceSave.saved', 'Saved to device')}
        </Text>
      ) : null}
      {state === 'failed' ? (
        <Text accessibilityLiveRegion="polite" style={styles.status}>
          {t(
            'files.fileDeviceSave.failed',
            'Could not save the file. Check the connection or reopen the file and try again.'
          )}
        </Text>
      ) : null}
      <SheetPrimaryButton
        icon={Download}
        label={
          state === 'saving'
            ? t('files.fileDeviceSave.saving', 'Saving file…')
            : t('files.fileDeviceSave.action', 'Save to device')
        }
        busy={state === 'saving'}
        disabled={state === 'saving'}
        onPress={() => void save()}
      />
      {state === 'saving' ? (
        <MobileStateButton label={t('common.cancel', 'Cancel')} onPress={saver.cancel} />
      ) : null}
    </View>
  )
}
