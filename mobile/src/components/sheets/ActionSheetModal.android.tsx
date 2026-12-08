import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import {
  CircularProgressIndicator,
  Column,
  Host,
  HorizontalDivider,
  Icon,
  ListItem,
  ModalBottomSheet,
  RNHostView,
  Row,
  Text,
  type ModalBottomSheetRef
} from '@expo/ui/jetpack-compose'
import {
  alpha,
  clickable,
  fillMaxWidth,
  padding,
  selectable,
  semantics,
  size,
  verticalScroll
} from '@expo/ui/jetpack-compose/modifiers'
import { materialSeedColor } from '../../theme/mobile-theme'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useBottomDrawerModalHost } from '../bottom-drawer/bottom-drawer-modal-host-scope'
import { useMaterialSymbolImages } from '../icons/material-symbol-images'
import { actionSheetTitleText, useActionSheetPress } from './action-sheet-press'
import { actionSheetGroups, type ActionSheetModalProps } from './ActionSheetContent'
import { DIALOG_HOST_STYLE } from './native-dialog-host'
import { DrawnActionSheetModal } from './DrawnActionSheetModal'

export { ActionSheetContent } from './ActionSheetContent'
export type { ActionSheetAction, ActionSheetModalProps } from './ActionSheetContent'

// Material 3's disabled content opacity.
const DISABLED_ALPHA = 0.38
const CHECK_SYMBOL = 'check'
const CHEVRON_SYMBOL = 'chevron_right'
const ICON_SIZE = 24
const SPINNER_SIZE = 20

/** A Material 3 modal bottom sheet of list items. */
export function ActionSheetModal(props: ActionSheetModalProps) {
  // A shared drawer Modal can unmount under a sheet in its own window, so those keep the drawn one;
  // a subject tile is drawn too, as the Material sheet has none.
  if (useBottomDrawerModalHost() !== null || props.headerIcon) {
    return <DrawnActionSheetModal {...props} />
  }
  return <MaterialActionSheet {...props} />
}

function MaterialActionSheet({
  visible,
  title,
  titleAccessibilityLabel,
  message,
  centeredTitle,
  subtitle,
  subtitleAccessibilityLabel,
  groupDestructive,
  actions,
  cancelLabel,
  onClose,
  onAfterClose
}: ActionSheetModalProps) {
  const scheme = useMobileColorScheme()
  const colors = useMobileColors()
  const sheetRef = useRef<ModalBottomSheetRef>(null)
  const { press, flush } = useActionSheetPress(onClose)
  const images = useMaterialSymbolImages(
    visible
      ? [
          CHECK_SYMBOL,
          CHEVRON_SYMBOL,
          ...actions.flatMap((action) => action.icon?.nativeSymbol?.android ?? [])
        ]
      : []
  )
  // The sheet stays composed through its hide animation; each closing gets a fresh one next time.
  const [open, setOpen] = useState(visible)
  const [closings, setClosings] = useState(0)
  if (visible && !open) {
    setOpen(true)
  }
  const latest = useRef({ visible, onAfterClose, flush })
  useEffect(() => {
    latest.current = { visible, onAfterClose, flush }
  })
  const hiding = useRef(false)
  useEffect(() => {
    if (visible || !open || hiding.current) {
      return
    }
    hiding.current = true
    void Promise.resolve(sheetRef.current?.hide())
      .catch(() => undefined)
      .then(() => {
        hiding.current = false
        setClosings((count) => count + 1)
        setOpen(latest.current.visible)
      })
  }, [visible, open])
  useEffect(() => {
    if (closings > 0) {
      latest.current.flush()
      latest.current.onAfterClose?.()
    }
  }, [closings])

  if (!open) {
    return null
  }
  const heading = actionSheetTitleText(title, titleAccessibilityLabel)
  return (
    <Host
      matchContents
      colorScheme={scheme}
      seedColor={materialSeedColor}
      style={DIALOG_HOST_STYLE}
    >
      <ModalBottomSheet
        key={closings}
        ref={sheetRef}
        // A swipe, the scrim or Back; a row press has already closed through `onClose`.
        onDismissRequest={() => {
          if (latest.current.visible) {
            onClose()
          }
        }}
      >
        <Column modifiers={[fillMaxWidth(), verticalScroll(), padding(0, 0, 0, 16)]}>
          {heading ? (
            <Text
              style={{ typography: 'titleMedium', ...(centeredTitle && CENTERED) }}
              modifiers={[fillMaxWidth(), padding(16, 0, 16, 4)]}
            >
              {heading}
            </Text>
          ) : null}
          {subtitle ? (
            <Text
              style={{ typography: 'bodyMedium', ...(centeredTitle && CENTERED) }}
              color={colors.textSecondary}
              modifiers={[
                fillMaxWidth(),
                padding(16, 0, 16, 8),
                ...(subtitleAccessibilityLabel
                  ? [semantics({ contentDescription: subtitleAccessibilityLabel })]
                  : [])
              ]}
            >
              {subtitle}
            </Text>
          ) : null}
          {message ? (
            <Text
              style={{ typography: 'bodyMedium' }}
              color={colors.textSecondary}
              modifiers={[padding(16, 0, 16, 8)]}
            >
              {message}
            </Text>
          ) : null}
          {actionSheetGroups(actions, groupDestructive).flatMap((group, index) => [
            ...(index > 0
              ? [
                  <HorizontalDivider
                    key={`${group.key}-divider`}
                    modifiers={[padding(0, 8, 0, 8)]}
                  />
                ]
              : []),
            ...group.actions.map((action) => {
              const symbol = action.icon?.nativeSymbol?.android
              const icon = symbol ? images.get(symbol) : undefined
              const check = images.get(CHECK_SYMBOL)
              const chevron = action.navigates ? images.get(CHEVRON_SYMBOL) : undefined
              const inactive = action.disabled === true || action.loading === true
              return (
                <ListItem
                  key={action.id ?? action.label}
                  colors={{
                    containerColor: TRANSPARENT,
                    ...(action.destructive
                      ? { contentColor: colors.statusRed, leadingContentColor: colors.statusRed }
                      : {})
                  }}
                  modifiers={[
                    // A checkable row is a radio choice, so TalkBack announces which one is current.
                    ...(inactive
                      ? []
                      : action.checked === undefined
                        ? [clickable(() => press(action))]
                        : [selectable(action.checked, () => press(action), 'radioButton')]),
                    ...(action.disabled ? [alpha(DISABLED_ALPHA)] : []),
                    ...(action.accessibilityLabel
                      ? [semantics({ contentDescription: action.accessibilityLabel })]
                      : [])
                  ]}
                >
                  <ListItem.HeadlineContent>
                    <Text>{action.label}</Text>
                  </ListItem.HeadlineContent>
                  {action.hint ? (
                    <ListItem.SupportingContent>
                      <Text>{action.hint}</Text>
                    </ListItem.SupportingContent>
                  ) : null}
                  {action.renderIcon ? (
                    <ListItem.LeadingContent>
                      <RNHostView matchContents>
                        <View>{action.renderIcon()}</View>
                      </RNHostView>
                    </ListItem.LeadingContent>
                  ) : icon ? (
                    <ListItem.LeadingContent>
                      <Icon source={icon} size={ICON_SIZE} />
                    </ListItem.LeadingContent>
                  ) : null}
                  {action.loading || action.status || (action.checked && check) || chevron ? (
                    <ListItem.TrailingContent>
                      <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 8 }}>
                        {action.status ? <Text>{action.status}</Text> : null}
                        {action.loading ? (
                          <CircularProgressIndicator
                            modifiers={[size(SPINNER_SIZE, SPINNER_SIZE)]}
                          />
                        ) : action.checked && check ? (
                          <Icon source={check} size={ICON_SIZE} />
                        ) : null}
                        {chevron ? <Icon source={chevron} size={ICON_SIZE} /> : null}
                      </Row>
                    </ListItem.TrailingContent>
                  ) : null}
                </ListItem>
              )
            })
          ])}
          {cancelLabel ? <HorizontalDivider modifiers={[padding(0, 8, 0, 8)]} /> : null}
          {cancelLabel ? (
            <ListItem colors={{ containerColor: TRANSPARENT }} modifiers={[clickable(onClose)]}>
              <ListItem.HeadlineContent>
                <Text>{cancelLabel}</Text>
              </ListItem.HeadlineContent>
            </ListItem>
          ) : null}
        </Column>
      </ModalBottomSheet>
    </Host>
  )
}

const TRANSPARENT = 'transparent'
const CENTERED = { textAlign: 'center' } as const
