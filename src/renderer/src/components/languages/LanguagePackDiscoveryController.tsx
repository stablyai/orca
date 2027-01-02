import { useMemo, useState } from 'react'
import { useLanguageReadiness } from '@/i18n/language-readiness'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { trackPromoCard, useTrackPromoCardShown } from '@/lib/notifications/promo-card-telemetry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { usePluginLanguagePacks } from '@/store/plugins/localization/plugin-language-packs'
import {
  deviceLanguageOffer,
  offerSummary,
  type DeviceLanguageOffer
} from './device-language-offer'
import { useLanguageOfferAction } from './use-language-offer-action'
import { useLanguagePackCatalog } from './use-language-pack-catalog'
import { LanguagePackSuggestionCard } from './LanguagePackSuggestionCard'

export function LanguagePackDiscoveryController({
  eligible
}: {
  eligible: boolean
}): React.JSX.Element | null {
  const detectedTag = useLanguageReadiness((state) => state.detection?.detectedTag ?? null)
  const activeModal = useAppStoreKey('activeModal')
  const activeView = useAppStoreKey('activeView')
  const tourActive = useAppStoreKey('activeContextualTourId', (id) => id !== null)
  const installed = usePluginLanguagePacks()
  const catalog = useLanguagePackCatalog(eligible)
  const recommendation = useMemo(
    () => deviceLanguageOffer(installed, catalog.packs, detectedTag),
    [installed, catalog.packs, detectedTag]
  )
  const action = useLanguageOfferAction()
  // Accepted and not yet switched: its card stays through the trust dialog, progress and errors.
  const [accepted, setAccepted] = useState<DeviceLanguageOffer | null>(null)
  const [closed, setClosed] = useState(false)
  const blocked = activeModal !== 'none' || activeView === 'settings' || tourActive
  const offer = closed
    ? null
    : eligible
      ? (accepted ?? recommendation)
      : action.progress
        ? accepted
        : null
  const shown = useCornerCardTurn(
    'language-pack',
    offer !== null && (!blocked || action.progress !== null)
  )
  useTrackPromoCardShown('language-pack', shown)
  const error = accepted && !action.progress ? action.errorFor(accepted) : null
  // Work the user started, and how it failed, stays up whoever has the turn.
  if (!offer || !(shown || action.progress || error)) {
    return null
  }
  const close = (): void => {
    setClosed(true)
    setAccepted(null)
    void appStoreActions.updateSettings({ languagePackSuggestionShown: true })
  }
  return (
    <LanguagePackSuggestionCard
      offer={offerSummary(offer)}
      progress={action.progress}
      error={error}
      onClose={() => {
        // Closing after a failed install is not a no.
        if (!accepted) {
          trackPromoCard('language-pack', 'dismissed')
        }
        close()
      }}
      onAccept={() => {
        if (!accepted) {
          trackPromoCard('language-pack', 'accepted')
        }
        setAccepted(offer)
        // Why close on success: the "Now using" toast takes over from here.
        void action.accept(offer).then((switched) => {
          if (switched) {
            close()
          }
        })
      }}
    />
  )
}
