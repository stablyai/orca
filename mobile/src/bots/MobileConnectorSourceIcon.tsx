import type { ReactNode } from 'react'
import Svg, { Path } from 'react-native-svg'
import type { ConnectorSource } from '../../../src/shared/connectors/external-conversation-link'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

// Slack's mark in its four colours; joined, its one-colour mark.
const SLACK_PARTS: readonly (readonly [fill: string, d: string])[] = [
  [
    '#E01E5A',
    'M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z'
  ],
  [
    '#36C5F0',
    'M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z'
  ],
  [
    '#2EB67D',
    'M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z'
  ],
  [
    '#ECB22E',
    'M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z'
  ]
]

// The desktop's monochrome marks (src/renderer/src/components/icons), for a connector source.
const SOURCE_PATHS: Record<ConnectorSource, string> = {
  github:
    'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z',
  slack: SLACK_PARTS.map(([, d]) => d).join(''),
  linear:
    'M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z',
  discord:
    'M16.0742 4.45014C14.9244 3.92097 13.7106 3.54556 12.4638 3.3335C12.2932 3.64011 12.1388 3.95557 12.0013 4.27856C10.6732 4.07738 9.32261 4.07738 7.99451 4.27856C7.85694 3.9556 7.70257 3.64014 7.53203 3.3335C6.28441 3.54735 5.06981 3.92365 3.91889 4.45291C1.63401 7.85128 1.01462 11.1652 1.32431 14.4322C2.6624 15.426 4.16009 16.1819 5.7523 16.6668C6.11082 16.1821 6.42806 15.6678 6.70066 15.1295C6.18289 14.9351 5.68315 14.6953 5.20723 14.4128C5.33249 14.3215 5.45499 14.2274 5.57336 14.136C6.95819 14.7907 8.46965 15.1302 9.99997 15.1302C11.5303 15.1302 13.0418 14.7907 14.4266 14.136C14.5463 14.2343 14.6688 14.3284 14.7927 14.4128C14.3159 14.6957 13.8152 14.9361 13.2965 15.1309C13.5688 15.669 13.8861 16.1828 14.2449 16.6668C15.8385 16.1838 17.3373 15.4283 18.6756 14.4335C19.039 10.645 18.0549 7.36145 16.0742 4.45014ZM7.09294 12.423C6.22992 12.423 5.51693 11.6357 5.51693 10.6671C5.51693 9.69852 6.20514 8.90427 7.09019 8.90427C7.97524 8.90427 8.68272 9.69852 8.66758 10.6671C8.65244 11.6357 7.97248 12.423 7.09294 12.423ZM12.907 12.423C12.0426 12.423 11.3324 11.6357 11.3324 10.6671C11.3324 9.69852 12.0206 8.90427 12.907 8.90427C13.7934 8.90427 14.4954 9.69852 14.4803 10.6671C14.4651 11.6357 13.7865 12.423 12.907 12.423Z',
  imessage:
    'M12 2C6.1 2 1.3 6 1.3 11c0 2.8 1.55 5.3 4 6.95-.19 1.5-.84 2.82-1.84 3.71 1.84-.1 3.8-.7 5.22-1.78 1.06.26 2.17.39 3.32.39 5.91 0 10.7-4.03 10.7-9.02C22.7 6 17.91 2 12 2Z',
  telegram:
    'M20.665 3.717l-17.73 6.837c-1.21.486-1.203 1.161-.222 1.462l4.552 1.42 10.532-6.645c.498-.303.953-.14.579.192l-8.533 7.701-.316 4.725c.462 0 .666-.212.925-.462l2.221-2.16 4.62 3.413c.852.47 1.464.228 1.676-.789l3.035-14.303c.312-1.247-.475-1.812-1.24-1.391z',
  lark: 'M4.2 5.2L12.8 11.1L9.2 14.3L3.5 9.1C3.1 8.7 3.1 7.9 3.4 7.3L4.2 5.2ZM12.8 11.1L20.6 7.4C20.2 10.7 18.6 13.7 16.0 15.8L9.2 14.3L12.8 11.1ZM4.2 5.2L12.8 11.1L15.4 8.8L7.6 3.7C6.4 2.9 4.8 3.6 4.2 5.2ZM9.2 14.3L16.0 15.8C13.3 18.0 9.8 19.3 6.2 19.5C7.0 17.5 8.0 15.7 9.2 14.3Z',
  // Two chat bubbles, as the desktop's WeixinIcon draws them.
  weixin:
    'M9.2 3.6c-4 0-7.2 2.7-7.2 6 0 1.9 1.1 3.6 2.9 4.7l-.7 2.2 2.5-1.3c.8.2 1.6.4 2.5.4h.5a5.6 5.6 0 0 1-.3-1.8c0-3.3 3.1-6 7-6h.5c-.6-2.4-2.9-4.2-5.9-4.2Zm-2.6 2.9a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm5 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2ZM22 13.8c0-2.7-2.6-4.9-5.9-4.9s-5.9 2.2-5.9 4.9 2.6 4.9 5.9 4.9c.7 0 1.4-.1 2-.3l2 1.1-.6-1.8c1.5-.9 2.5-2.3 2.5-3.9Zm-7.9-1.4a.8.8 0 1 1 0 1.7.8.8 0 0 1 0-1.7Zm4 0a.8.8 0 1 1 0 1.7.8.8 0 0 1 0-1.7Z'
}

// GitHub's mark is drawn on a 16-unit grid, Discord's on 20, the others on 24.
export const SOURCE_ICON_VIEW_BOX: Record<ConnectorSource, number> = {
  github: 16,
  slack: 24,
  linear: 24,
  discord: 20,
  imessage: 24,
  telegram: 24,
  lark: 24,
  weixin: 24
}

/** `mask` and `children` (its defs) let a row cut a badge's gap out of the mark. */
export function MobileConnectorSourceIcon({
  source,
  size = 14,
  mask,
  children
}: {
  source: ConnectorSource
  size?: number
  mask?: string
  children?: ReactNode
}) {
  const colors = useMobileColors()
  const side = SOURCE_ICON_VIEW_BOX[source]
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${side} ${side}`} fill={colors.textSecondary}>
      <Path d={SOURCE_PATHS[source]} mask={mask} />
      {children}
    </Svg>
  )
}

// Google's "G", as the desktop's GoogleIcon; Google is a connector, not a suggestion source.
export function MobileGoogleMark({ size = 14 }: { size?: number }) {
  const colors = useMobileColors()
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={colors.textSecondary}>
      <Path d="M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z" />
    </Svg>
  )
}

// Google's "G" in its four colours, as the desktop's google.svg (48-unit grid).
const GOOGLE_PARTS: readonly (readonly [fill: string, d: string])[] = [
  [
    '#EA4335',
    'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'
  ],
  [
    '#4285F4',
    'M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'
  ],
  [
    '#FBBC05',
    'M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'
  ],
  [
    '#34A853',
    'M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z'
  ]
]

/** A connector's logo in its brand colours, where the mark names the connector (its rows, setup, cards); the
 *  one-colour marks stay for glyphs beside text, as on the desktop. GitHub's brand mark is black or white. */
export function MobileConnectorLogo({
  source,
  size = 14
}: {
  source: ConnectorSource | 'google'
  size?: number
}) {
  const colors = useMobileColors()
  if (source === 'slack' || source === 'google') {
    const side = source === 'google' ? 48 : 24
    return (
      <Svg width={size} height={size} viewBox={`0 0 ${side} ${side}`}>
        {(source === 'google' ? GOOGLE_PARTS : SLACK_PARTS).map(([fill, d]) => (
          <Path key={fill} d={d} fill={fill} />
        ))}
      </Svg>
    )
  }
  const side = SOURCE_ICON_VIEW_BOX[source]
  const fill =
    source === 'github'
      ? colors.textPrimary
      : source === 'linear'
        ? '#5E6AD2'
        : source === 'telegram'
          ? '#26A5E4'
          : source === 'lark'
            ? '#3370FF'
            : source === 'imessage'
              ? '#34C759'
              : '#5865F2'
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${side} ${side}`} fill={fill}>
      <Path d={SOURCE_PATHS[source]} />
    </Svg>
  )
}
