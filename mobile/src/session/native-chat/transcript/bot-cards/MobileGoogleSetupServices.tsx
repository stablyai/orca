// What the bot may use of Google, picked before you sign in.
import {
  GOOGLE_SERVICE_CHOICES,
  type GoogleServiceChoice
} from '../../../../../../src/shared/google/google-scopes'
import { MobileGoogleProductIcon } from '../../../../bots/MobileGoogleProductIcon'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatCardNote } from '../kit/MobileNativeChatCard'
import { MobileNativeChatCardRow, MobileNativeChatCardRows } from '../kit/MobileNativeChatCardRow'
import { googleChoiceLabel } from './mobile-google-setup-copy'

export function MobileGoogleSetupServices({
  picked,
  onChange,
  disabled,
  fontScale
}: {
  picked: readonly GoogleServiceChoice[]
  onChange: (update: (now: GoogleServiceChoice[]) => GoogleServiceChoice[]) => void
  disabled: boolean
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <>
      <MobileNativeChatCardRows>
        {GOOGLE_SERVICE_CHOICES.map((choice) => (
          <MobileNativeChatCardRow
            key={choice}
            icon={<MobileGoogleProductIcon product={choice} size={20} />}
            title={
              choice === 'files'
                ? t('chat.botCards.google.choice.drive', 'Drive')
                : googleChoiceLabel(t, choice)
            }
            checked={picked.includes(choice)}
            disabled={disabled}
            onPress={() =>
              onChange((now) =>
                GOOGLE_SERVICE_CHOICES.filter((entry) => now.includes(entry) !== (entry === choice))
              )
            }
            fontScale={fontScale}
          />
        ))}
      </MobileNativeChatCardRows>
      <MobileNativeChatCardNote fontScale={fontScale}>
        {t('chat.botCards.google.services.findsNames', 'It also looks up names in your contacts.')}
      </MobileNativeChatCardNote>
    </>
  )
}
