import { useEffect, useState } from 'react'
import { View } from 'react-native'
import type { BotGroupSearchHit } from '../../../src/shared/bots/bot-group-room-marks'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { MobileSearchField } from '../components/controls/MobileSearchField'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { SettingsNote } from '../settings/settings-screen-frame'
import { spacing } from '../theme/mobile-theme'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botFailureMessage } from './core/bot-failure-message'
import { groupSearch } from './bot-group-operations'

const TYPING_PAUSE_MS = 250

type SearchProps = {
  client: RpcClient
  groupId: string
  onOpen: (hit: BotGroupSearchHit) => void
  onClose: () => void
}

/** Finds posts by their words in every room of the group; a tap opens the room there. */
export function MobileBotGroupSearchSheet({
  visible,
  ...props
}: SearchProps & { visible: boolean }) {
  return (
    <BottomDrawer visible={visible} onClose={props.onClose} fillAvailable>
      <SearchContent {...props} />
    </BottomDrawer>
  )
}

function SearchContent({ client, groupId, onOpen, onClose }: SearchProps) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<BotGroupSearchHit[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const words = query.trim()
  useEffect(() => {
    if (!words) {
      return
    }
    let closed = false
    const timer = setTimeout(() => {
      void groupSearch
        .request(client, { groupId, query: words })
        .then((reply) => {
          const { hits } = groupSearch.interpret(reply)
          if (!closed) {
            setFound(hits)
            setError(null)
          }
        })
        .catch(
          (failure: unknown) => !closed && setError(botFailureMessage(failure) ?? String(failure))
        )
    }, TYPING_PAUSE_MS)
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [client, groupId, words])
  const label = t('bots.groups.search.open', 'Search this group')
  const day = new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' })
  return (
    <>
      <SheetHeader title={label} onClose={onClose} />
      <MobileSearchField
        value={query}
        onChangeText={setQuery}
        onClear={() => setQuery('')}
        placeholder={label}
        accessibilityLabel={label}
        autoFocus
      />
      {error ? (
        <SettingsNote error>{error}</SettingsNote>
      ) : words && found ? (
        found.length === 0 ? (
          <SettingsNote>{t('bots.groups.search.none', 'No messages found')}</SettingsNote>
        ) : (
          <View style={{ paddingTop: spacing.md }}>
            <ListGroup>
              {found.map((hit) => (
                <ListRow
                  key={hit.postId}
                  title={[
                    hit.author.id === null ? t('bots.groups.post.you', 'You') : hit.author.name,
                    ...(hit.threadTitle ? [hit.threadTitle] : [])
                  ].join(' · ')}
                  subtitle={hit.text}
                  value={day.format(hit.at)}
                  onPress={() => onOpen(hit)}
                />
              ))}
            </ListGroup>
          </View>
        )
      ) : null}
    </>
  )
}
