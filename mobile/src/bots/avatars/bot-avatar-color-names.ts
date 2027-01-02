import type { Translate } from '../../i18n/mobile-i18n'

export function botAvatarColorNames(t: Translate): Record<string, string> {
  return {
    '#b3dbf4': t('bots.picture.colorSky', 'Sky'),
    '#ffffff': t('bots.picture.colorWhite', 'White'),
    '#c9b8e8': t('bots.picture.colorLavender', 'Lavender'),
    '#f4c4cf': t('bots.picture.colorPink', 'Pink'),
    '#f8cfa8': t('bots.picture.colorPeach', 'Peach'),
    '#f6e3a1': t('bots.picture.colorButter', 'Butter'),
    '#c5dfb5': t('bots.picture.colorSage', 'Sage'),
    '#b5e3d8': t('bots.picture.colorMint', 'Mint'),
    '#8fa3b8': t('bots.picture.colorSlate', 'Slate'),
    '#3a3f4b': t('bots.picture.colorGraphite', 'Graphite'),
    '#1f2126': t('bots.picture.colorInk', 'Ink')
  }
}
