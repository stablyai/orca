// What the bot may use of Google, picked before you sign in.
import {
  GOOGLE_DEFAULT_CHOICES,
  googleChoices,
  type GoogleServiceChoice
} from '../../../../../../src/shared/google/google-scopes'
import { View } from 'react-native'
import { MobileGoogleProductIcon } from '../../../../bots/connectors/MobileGoogleProductIcon'
import { ListRow } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { MobileNativeChatCardNote } from '../kit/MobileNativeChatCard'
import { MobileNativeChatCardRow, MobileNativeChatCardRows } from '../kit/MobileNativeChatCardRow'
import { googleChoiceLabel } from './mobile-google-setup-copy'

export function MobileGoogleSetupServices({
  picked,
  onChange,
  disabled,
  readOnlyAvailable,
  fontScale
}: {
  picked: readonly GoogleServiceChoice[]
  onChange: (update: (now: GoogleServiceChoice[]) => GoogleServiceChoice[]) => void
  disabled: boolean
  readOnlyAvailable: boolean
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <>
      <MobileNativeChatCardRows>
        {GOOGLE_DEFAULT_CHOICES.map((choice) => {
          const checked =
            picked.includes(choice) || (choice === 'gmail' && picked.includes('gmail-readonly'))
          return (
            <View key={choice}>
              <MobileNativeChatCardRow
                icon={<MobileGoogleProductIcon product={choice} size={20} />}
                title={googleChoiceLabel(t, choice)}
                checked={checked}
                disabled={disabled}
                wraps
                onPress={() =>
                  onChange((now) => {
                    const selected =
                      now.includes(choice) || (choice === 'gmail' && now.includes('gmail-readonly'))
                    return googleChoices(
                      selected
                        ? now.filter(
                            (entry) =>
                              entry !== choice && (choice !== 'gmail' || entry !== 'gmail-readonly')
                          )
                        : [...now, choice]
                    )
                  })
                }
                fontScale={fontScale}
              />
              {choice === 'gmail' && checked && readOnlyAvailable ? (
                <View accessibilityRole="radiogroup" style={{ paddingLeft: spacing.lg }}>
                  <ListRow
                    title={t('chat.botCards.google.gmail.readOnly', 'Read only')}
                    subtitle={t(
                      'chat.botCards.google.gmail.readOnlyNote',
                      'Search and read emails.'
                    )}
                    selected={picked.includes('gmail-readonly')}
                    disabled={disabled}
                    onPress={() =>
                      onChange((now) =>
                        googleChoices([
                          ...now.filter((entry) => entry !== 'gmail'),
                          'gmail-readonly'
                        ])
                      )
                    }
                  />
                  <ListRow
                    title={t('chat.botCards.google.gmail.manage', 'Read, send and manage')}
                    subtitle={t(
                      'chat.botCards.google.gmail.manageNote',
                      'Read emails, create drafts, send messages, archive emails, and manage labels.'
                    )}
                    selected={picked.includes('gmail')}
                    disabled={disabled}
                    onPress={() =>
                      onChange((now) =>
                        googleChoices([
                          ...now.filter((entry) => entry !== 'gmail-readonly'),
                          'gmail'
                        ])
                      )
                    }
                  />
                </View>
              ) : null}
            </View>
          )
        })}
      </MobileNativeChatCardRows>
      <MobileNativeChatCardNote fontScale={fontScale}>
        {t('chat.botCards.google.services.findsNames', 'It also looks up names in your contacts.')}
      </MobileNativeChatCardNote>
    </>
  )
}
