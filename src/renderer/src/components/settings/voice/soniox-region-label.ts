import type { Translate } from '@/i18n/use-translate'
import type { SonioxRegion } from '../../../../../shared/speech/soniox-region'

export function sonioxRegionLabel(region: SonioxRegion, t: Translate): string {
  switch (region) {
    case 'us':
      return t('components.settings.voice.soniox.region.us', 'United States')
    case 'eu':
      return t('components.settings.voice.soniox.region.eu', 'European Union')
    case 'jp':
      return t('components.settings.voice.soniox.region.jp', 'Japan')
    case 'in':
      return t('components.settings.voice.soniox.region.in', 'India')
  }
}
