import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { searchMobilePrBaseRefs } from '../../creation/mobile-pr-create-draft'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { MobileSearchField } from '../../../../components/controls/MobileSearchField'
import type { MobilePrTab } from '../use-mobile-pr-tab'
import { prSheetStylesSheet } from '../pr-tab-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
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
  const sheetStyles = useThemedStyles(prSheetStylesSheet)
  const t = useMobileTranslation()
  const { client, worktreeId } = tab
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<string[] | null>(null)
  const [answeredQuery, setAnsweredQuery] = useState('')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const trimmed = query.trim()
    if (!client || !trimmed) {
      setResults(null)
      setFailed(false)
      return
    }
    let stale = false
    setFailed(false)
    // Same debounce as desktop's base search.
    const timer = setTimeout(() => {
      void searchMobilePrBaseRefs(client, worktreeId, trimmed)
        .then((refs) => {
          if (!stale) {
            setResults(refs)
            setAnsweredQuery(trimmed)
            setFailed(false)
          }
        })
        .catch(() => {
          if (!stale) {
            setResults(null)
            setFailed(true)
          }
        })
    }, 200)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [client, query, worktreeId])

  const options = results ?? (current ? [current] : null)
  const searching = answeredQuery !== query.trim()
  const currentBranch = hostedReviewBaseLabel(current)
  return (
    <View>
      <SheetHeader
        title={t('pullRequest.createSheet.base', 'Base')}
        leading={{ label: t('common.back', 'Back'), onPress: onBack }}
      />
      <View style={sheetStyles.body}>
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('pullRequest.createSheet.searchBranches', 'Search branches')}
          autoFocus
        />
        {failed ? (
          <Text style={sheetStyles.error}>
            {t('pullRequest.createSheet.branchSearchFailed', 'Branch search failed.')}
          </Text>
        ) : !options ? null : options.length === 0 ? (
          // Hidden, not removed, while a newer search runs, so the sheet keeps its height.
          <Text
            style={[sheetStyles.note, searching && sheetStyles.noteHidden]}
            aria-hidden={searching}
          >
            {t('pullRequest.createSheet.noBranches', 'No matching branches')}
          </Text>
        ) : (
          <ListGroup>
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
          </ListGroup>
        )}
      </View>
    </View>
  )
}
