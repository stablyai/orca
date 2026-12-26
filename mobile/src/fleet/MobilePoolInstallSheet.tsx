import { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { Copy, Eye, EyeOff } from 'lucide-react-native'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { LIST_ROW_PADDING } from '../components/list/ListGroup'
import type { MobileWorkerJoin } from './use-mobile-worker-join'

/**
 * A pool's helm install command with its single-use links masked. Show mints one link and keeps
 * showing it until copied; Copy copies that one, or mints a fresh one.
 */
export function MobilePoolInstallSheet({
  pool,
  join,
  onClose,
  onCopy
}: {
  pool: string | null
  join: MobileWorkerJoin
  onClose: () => void
  onCopy: (text: string, done: string) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [masked, setMasked] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setMasked(null)
    setRevealed(null)
    if (pool === null) {
      return
    }
    let live = true
    void join.readInstallCommandPreview(pool).then((command) => live && setMasked(command))
    return () => {
      live = false
    }
  }, [pool])
  const work = (task: () => Promise<void>) => {
    setBusy(true)
    void task().finally(() => setBusy(false))
  }
  return (
    <ActionSheetModal
      visible={pool !== null}
      title={t('fleet.join.card.installCommand', 'Install command')}
      message={t(
        'fleet.join.card.installHint',
        'One helm command makes the namespace, the join Secret and the pods; they join this coordinator by themselves. The pool link is a secret: Show reveals one, and each copy makes a new single-use link.'
      )}
      onClose={onClose}
      actions={
        pool === null
          ? []
          : [
              {
                label: t('fleet.join.card.copyInstall', 'Copy install command'),
                icon: Copy,
                disabled: busy,
                skipAutoClose: true,
                onPress: () =>
                  work(async () => {
                    const command = revealed ?? (await join.readInstallCommand(pool))
                    if (command === null) {
                      return
                    }
                    // A copied link is spent from the screen's point of view: the next copy mints another.
                    setRevealed(null)
                    onCopy(
                      command,
                      t(
                        'fleet.join.card.installCopied',
                        'Install command copied. Run it where helm reaches the cluster; pods join and show up here.'
                      )
                    )
                  })
              },
              {
                label: revealed
                  ? t('fleet.join.card.hideLink', 'Hide pool link')
                  : t('fleet.join.card.showLink', 'Show pool link'),
                icon: revealed ? EyeOff : Eye,
                disabled: busy,
                skipAutoClose: true,
                onPress: () =>
                  work(async () => {
                    setRevealed(revealed ? null : await join.readInstallCommand(pool))
                  })
              }
            ]
      }
    >
      <View style={styles.box}>
        <ScrollView style={styles.scroll} nestedScrollEnabled>
          <Text style={styles.code} selectable={revealed === null}>
            {revealed ?? masked ?? '…'}
          </Text>
        </ScrollView>
      </View>
    </ActionSheetModal>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  box: {
    marginHorizontal: LIST_ROW_PADDING,
    marginBottom: spacing.md,
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  scroll: { maxHeight: 220 },
  code: {
    ...type.codeDense,
    color: colors.textPrimary,
    padding: spacing.md
  }
}))
