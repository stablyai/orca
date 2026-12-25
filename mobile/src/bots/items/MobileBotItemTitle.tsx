// The item page's title: tap to rename when the host takes an owner edit.
import { useEffect, useState } from 'react'
import { Pressable, Text, TextInput, type LayoutChangeEvent } from 'react-native'
import { BOT_ITEM_LIMITS, type BotItem } from '../../../../src/shared/bots/items/bot-items'
import { BOTS_ITEM_EDIT_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { editBotItemTitle } from './edit-bot-item-title'
import { MobileBotItemDescription } from './MobileBotItemDescription'

export function MobileBotItemTitle({
  item,
  client,
  online,
  onLayout,
  showToast
}: {
  item: BotItem
  client: RpcClient | null
  online: boolean
  onLayout: (event: LayoutChangeEvent) => void
  showToast: (message: string) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const takesEdit = useRouteCapability(BOTS_ITEM_EDIT_CAPABILITY)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(item.title)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!editing) {
      setDraft(item.title)
    }
  }, [editing, item.title])

  const commit = (): void => {
    const next = draft.trim()
    if (!next) {
      showToast(t('bots.items.view.titleRequired', 'An item needs a title.'))
      return
    }
    if (next === item.title || !client) {
      setEditing(false)
      return
    }
    setSaving(true)
    void editBotItemTitle(client, item.uid, next, item.version).then((outcome) => {
      setSaving(false)
      if (outcome.kind === 'done') {
        setEditing(false)
        return
      }
      if (outcome.kind === 'refused') {
        showToast(outcome.message)
      }
    })
  }

  if (!editing) {
    return (
      <>
        <Pressable
          disabled={!takesEdit || !online || !client}
          onPress={() => setEditing(true)}
          onLayout={onLayout}
          accessibilityRole={takesEdit ? 'button' : undefined}
          accessibilityLabel={
            takesEdit ? t('bots.items.view.renameTitle', 'Rename item') : item.title
          }
        >
          <Text style={styles.title}>{item.title}</Text>
        </Pressable>
        {item.description ? <MobileBotItemDescription text={item.description} /> : null}
      </>
    )
  }

  return (
    <>
      <TextInput
        autoFocus
        value={draft}
        editable={!saving}
        maxLength={BOT_ITEM_LIMITS.title}
        onChangeText={setDraft}
        onBlur={commit}
        onSubmitEditing={commit}
        onLayout={onLayout}
        style={[styles.title, { color: colors.textPrimary }]}
        accessibilityLabel={t('bots.items.view.renameTitle', 'Rename item')}
      />
      {item.description ? <MobileBotItemDescription text={item.description} /> : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  title: { ...type.detailTitle, color: colors.textPrimary }
}))
