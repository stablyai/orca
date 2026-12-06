import { useEffect, useState } from 'react'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { searchMobilePrBaseRefs } from '../../creation/mobile-pr-create-draft'
import type { MobilePrTab } from '../use-mobile-pr-tab'
import { MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ListRow } from '../../../../ui/components/ListRow'
import { ListSection } from '../../../../ui/components/ListSection'
import { SearchField } from '../../../../ui/components/SearchField'
import { SheetHeader } from '../../../../ui/components/sheet-header'
import { SheetField } from '../../../../ui/components/sheet-form'
import { ChevronRightGlyph } from '../../../../ui/glyphs'
import { Icon } from '../../../../ui/icon'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { hostedReviewBaseLabel } from '../../../../../../src/shared/source-control/hosted-review/hosted-review-refs'

// The Create PR sheet's base picker: desktop's ref search, as branch names.
export function PrBasePicker({
  tab,
  current,
  onPick,
  onBack
}: {
  tab: MobilePrTab
  current: string
  onPick: (base: string) => void
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const { client, worktreeId } = tab
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<string[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const trimmed = query.trim()
    if (!client || !trimmed) {
      setResults(null)
      return
    }
    let stale = false
    // Same debounce as desktop's base search.
    const timer = setTimeout(() => {
      void searchMobilePrBaseRefs(client, worktreeId, trimmed)
        .then((refs) => {
          if (!stale) {
            setResults(refs)
            setFailed(false)
          }
        })
        .catch(() => {
          if (!stale) {
            setResults([])
            setFailed(true)
          }
        })
    }, 200)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [client, query, worktreeId])

  const options = results ?? [current]
  const currentBranch = hostedReviewBaseLabel(current)
  return (
    <View>
      {/* Paper's picker sheet: ✕ goes back to the form without a change; a pick closes it. */}
      <SheetHeader
        kind="picker"
        title={t('pullRequest.createSheet.base', 'Base')}
        onClose={onBack}
        closeLabel={t('common.back', 'Back')}
      />
      <View className="px-4 pt-2">
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('pullRequest.createSheet.searchBranches', 'Search branches')}
          clearAccessibilityLabel={t('components.searchField.clearSearch', 'Clear search')}
          autoFocus
        />
      </View>
      {failed ? (
        <Text variant="footnote" tone="danger" className="px-4 pt-4">
          {t('pullRequest.createSheet.branchSearchFailed', 'Branch search failed.')}
        </Text>
      ) : options.length === 0 ? (
        <Text variant="footnote" tone="muted" className="px-4 pt-4">
          {t('pullRequest.createSheet.noBranches', 'No matching branches')}
        </Text>
      ) : (
        <ListSection variant="plain" className="pt-2 pb-4">
          {options.map((ref) => {
            const branch = hostedReviewBaseLabel(ref)
            return (
              <ListRow
                key={ref}
                title={branch}
                selected={branch === currentBranch}
                onPress={() => onPick(ref)}
              />
            )
          })}
        </ListSection>
      )}
    </View>
  )
}

// The Create sheet's Base: Paper's picker-style field (value, then a faint chevron) that opens the picker.
export function PrBaseField({
  base,
  disabled,
  onPress
}: {
  base: string
  disabled: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const label = t('pullRequest.createSheet.base', 'Base')
  const value = hostedReviewBaseLabel(base)
  return (
    <SheetField label={label}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${value}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
      >
        {({ pressed }) => (
          <MotionSurface
            className="h-11 flex-row items-center gap-3 rounded-md px-3"
            style={pressFillStyle(pressed, colors.fillPressed, colors.fill)}
          >
            <Text
              variant="mono"
              tone={disabled ? 'faint' : 'foreground'}
              numberOfLines={1}
              className="min-w-0 flex-1"
            >
              {value}
            </Text>
            <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
          </MotionSurface>
        )}
      </Pressable>
    </SheetField>
  )
}
