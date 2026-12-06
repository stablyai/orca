import { useMemo } from 'react'
import { ScrollView } from 'react-native'
import type { AskQuestion } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { KeyedBottomDrawer } from '../../../../components/bottom-drawer/keyed-bottom-drawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Text } from '../../../../ui/components/Text'
import {
  cn,
  MotionSurface,
  Pressable,
  ScrollView as CssScrollView,
  View
} from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
const sheetKey = () => 'option-preview'

export function MobileNativeChatOptionPreviewSheet({
  options,
  viewedIndex,
  selected,
  disabled,
  onView,
  onChoose,
  onClose
}: {
  options: AskQuestion['options']
  viewedIndex: number | null
  selected: readonly number[]
  disabled: boolean
  onView: (index: number) => void
  onChoose: (index: number) => void
  onClose: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const previews = useMemo(
    () => options.flatMap((option, index) => (option.preview ? [{ option, index }] : [])),
    [options]
  )
  return (
    <KeyedBottomDrawer
      sheet={viewedIndex}
      sheetKey={sheetKey}
      onClose={onClose}
      fillAvailable
      contentScrollable={false}
      dragContentToDismiss={false}
    >
      {(index) => {
        const option = options[index]!
        return (
          <>
            <SheetHeader
              title={option.label}
              subtitle={t('chat.ask.previewPosition', '{{current}} of {{total}}', {
                current: previews.findIndex((item) => item.index === index) + 1,
                total: previews.length
              })}
              onClose={onClose}
            />
            <ReadablePreview
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Option indices are immutable answer identities; changing pages resets both scroll axes.
              key={index}
              preview={option.preview ?? ''}
            />
            {previews.length > 1 ? (
              <CssScrollView
                horizontal
                className="my-1 grow-0"
                contentContainerClassName="grow justify-center"
              >
                {previews.map((item) => (
                  <Pressable
                    key={item.index}
                    accessibilityRole="button"
                    accessibilityLabel={t('chat.ask.optionPreview', '{{option}} preview', {
                      option: item.option.label
                    })}
                    accessibilityState={{ selected: item.index === index }}
                    onPress={() => onView(item.index)}
                  >
                    {({ pressed }) => (
                      <MotionSurface
                        className="size-11 items-center justify-center rounded-full"
                        style={pressFillStyle(pressed, colors.fillPressed)}
                      >
                        <View
                          className={cn(
                            'size-1.5 rounded-full',
                            item.index === index ? 'bg-foreground' : 'bg-separator'
                          )}
                        />
                      </MotionSurface>
                    )}
                  </Pressable>
                ))}
              </CssScrollView>
            ) : null}
            <SheetPrimaryButton
              label={
                selected.includes(index)
                  ? t('chat.ask.chosen', 'Chosen')
                  : t('chat.ask.chooseThis', 'Choose this')
              }
              disabled={disabled}
              onPress={() => onChoose(index)}
            />
          </>
        )
      }}
    </KeyedBottomDrawer>
  )
}

function ReadablePreview({ preview }: { preview: string }): React.JSX.Element {
  return (
    <CssScrollView
      className="min-h-0 flex-1 bg-card"
      showsVerticalScrollIndicator
      nestedScrollEnabled
    >
      <ScrollView horizontal showsHorizontalScrollIndicator nestedScrollEnabled>
        <Text selectable variant="mono" className="p-3">
          {preview}
        </Text>
      </ScrollView>
    </CssScrollView>
  )
}
