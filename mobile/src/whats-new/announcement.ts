import type { ComponentType } from 'react'
import type { ImageSourcePropType } from 'react-native'
import type { HomeTabId } from '../home/tabs/home-tabs'
import type { Translate } from '../i18n/mobile-i18n'

export type AnnouncementSceneProps = {
  page: number
  /** False draws each page as it ends: Reduce Motion, or a screen reader is on. */
  moving: boolean
  /** The person is trying something in the scene, so the pages stop turning by themselves. */
  onTouched: () => void
}

export type AnnouncementPage = {
  id: string
  title: (t: Translate) => string
  body: (t: Translate) => string
  /** How long the page stays before the next one; long enough for its scene to finish. */
  ms: number
}

export type Announcement = {
  /** The picture behind the scene, at most 128 KB. */
  art: ImageSourcePropType
  /** Drawn on a stage STAGE_WIDTH by STAGE_HEIGHT that is scaled to the phone. */
  Scene: ComponentType<AnnouncementSceneProps>
  pages: readonly [AnnouncementPage, ...AnnouncementPage[]]
  /** The button, and the Home tab it opens. */
  action: { label: (t: Translate) => string; tab: HomeTabId }
}

export type AnnouncementEntry = {
  /** Kept by the person's computers once shown, so it never changes after release. */
  id: string
  /** The day it was written, in epoch ms. It is no news to anyone who paired their first phone after it. */
  since: number
}

export const STAGE_WIDTH = 390
export const STAGE_HEIGHT = 478
