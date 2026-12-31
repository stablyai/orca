import type { ComponentProps } from 'react'
import type { NavBar } from '../components/nav-bar/NavBar'
import type { Translate } from '../i18n/mobile-i18n'
import { MobileBotFaceStack } from './avatars/MobileBotFaceStack'

/** The group's picture before its name, a chat avatar's 24pt slot. */
const NAV_FACES = 24

/** Who is in the group, beside and under its name in the bar; nothing until that is known. */
export function botGroupNavFaces(
  faces: ComponentProps<typeof MobileBotFaceStack>['faces'],
  workingCount: number,
  t: Translate
): Pick<ComponentProps<typeof NavBar>, 'titleLeading' | 'subtitle'> {
  if (faces.length === 0) {
    return {}
  }
  return {
    titleLeading: <MobileBotFaceStack faces={faces} slot={NAV_FACES} />,
    subtitle:
      workingCount > 0
        ? t('bots.groups.workingCount', '{{count}} working', { count: workingCount })
        : t('bots.groups.memberCount', '{{count}} bots', { count: faces.length })
  }
}
