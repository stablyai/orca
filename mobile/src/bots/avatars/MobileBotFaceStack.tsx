import { useEffect, useState, type ReactNode } from 'react'
import { Image, Text, View, type ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'
import {
  BOT_GROUP_FACE_GAP,
  BOT_GROUP_FACE_SLOT,
  botGroupFaces
} from '../../../../src/shared/bots/groups/bot-group-face-layout'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileBotAvatar } from './MobileBotAvatar'
import { useBotAvatarUpload } from './bot-avatar-uploads'

const FACE_IN_MS = 180
const FACE_OUT_MS = 140
const FACE_FROM_SCALE = 0.9

type DrawnFace = { key: string; style: ViewStyle; content: ReactNode }

/** A group's members as overlapping circles filling a bot avatar's square. */
export function MobileBotFaceStack({
  faces,
  group,
  hostKey,
  slot = 32,
  ringColor,
  pop = false
}: {
  faces: readonly { id: string; avatar: MobileBotAvatarSource }[]
  group?: { id: string; avatar?: string | null } | null
  hostKey?: string
  /** Side of the square, in pt; the row's avatar size by default. */
  slot?: number
  /** The surface behind it, which the gap between faces shows. */
  ringColor?: string
  /** A face picked in or out scales in from 0.9 and fades, as the members change. */
  pop?: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const uri = useBotAvatarUpload(group?.id ?? null, group?.avatar ?? null, hostKey, true)
  const surface = ringColor ?? colors.bgBase
  const scale = slot / BOT_GROUP_FACE_SLOT
  const gap = BOT_GROUP_FACE_GAP * scale
  const drawn: DrawnFace[] = botGroupFaces(faces, (face) => face.id, 1, true).map((face, index) => {
    const size = face.size * scale
    // Later circles sit on earlier ones; a ring in the row's colour keeps them apart.
    const ring = index > 0 ? gap : 0
    return {
      key: face.key,
      style: {
        position: 'absolute',
        borderColor: surface,
        left: face.x * scale - ring,
        top: face.y * scale - ring,
        borderWidth: ring,
        borderRadius: size / 2 + ring
      },
      content:
        'member' in face.face ? (
          <MobileBotAvatar avatar={face.face.member.avatar} size={size} circular />
        ) : (
          <View style={[styles.more, { width: size, height: size, borderRadius: size / 2 }]}>
            <Text style={[styles.moreText, { fontSize: Math.round(face.font * scale) }]}>
              +{face.face.more}
            </Text>
          </View>
        )
    }
  })
  const portraits = pop ? (
    <PoppingFaces drawn={drawn} />
  ) : (
    drawn.map((face) => (
      <View key={face.key} style={face.style}>
        {face.content}
      </View>
    ))
  )
  return (
    <View
      style={{ width: slot, height: slot }}
      accessibilityElementsHidden
      importantForAccessibility="no"
    >
      {uri ? (
        <GroupPicture key={group?.avatar} uri={uri} slot={slot}>
          {portraits}
        </GroupPicture>
      ) : (
        portraits
      )}
    </View>
  )
}

/** Each mounted image must load, even when a removed picture is restored from the cache. */
function GroupPicture({ uri, slot, children }: { uri: string; slot: number; children: ReactNode }) {
  const colors = useMobileColors()
  const [loaded, setLoaded] = useState(false)
  return (
    <>
      <Image
        source={{ uri }}
        accessibilityIgnoresInvertColors
        onLoad={() => setLoaded(true)}
        onError={() => setLoaded(false)}
        style={{
          position: 'absolute',
          width: slot,
          height: slot,
          borderRadius: slot / 2,
          backgroundColor: colors.bgRaised,
          opacity: loaded ? 1 : 0
        }}
      />
      {!loaded && children}
    </>
  )
}

function PoppingFaces({ drawn }: { drawn: readonly DrawnFace[] }) {
  const leaving = useLeavingFaces(drawn)
  // Faces drawn on the first render are the picture as it opened; only later ones pop in.
  const [opened, setOpened] = useState(false)
  useEffect(() => setOpened(true), [])
  return (
    <>
      {leaving.map((face) => (
        <PoppingFace key={`out:${face.key}`} style={face.style} present={false} enter={false}>
          {face.content}
        </PoppingFace>
      ))}
      {drawn.map((face) => (
        <PoppingFace key={face.key} style={face.style} present enter={opened}>
          {face.content}
        </PoppingFace>
      ))}
    </>
  )
}

/** Faces just picked out, drawn where they were until their exit ends. */
function useLeavingFaces(drawn: readonly DrawnFace[]): readonly DrawnFace[] {
  const keys = drawn.map((face) => face.key).join('\n')
  const [last, setLast] = useState({ keys, drawn })
  const [leaving, setLeaving] = useState<readonly DrawnFace[]>([])
  if (last.keys !== keys) {
    const now = new Set(drawn.map((face) => face.key))
    setLeaving([
      ...leaving.filter((face) => !now.has(face.key)),
      ...last.drawn.filter((face) => !now.has(face.key))
    ])
    setLast({ keys, drawn })
  }
  useEffect(() => {
    if (leaving.length === 0) {
      return undefined
    }
    const timer = setTimeout(() => setLeaving([]), FACE_OUT_MS)
    return () => clearTimeout(timer)
  }, [leaving])
  return leaving
}

function PoppingFace({
  style,
  present,
  enter,
  children
}: {
  style: ViewStyle
  /** False: drawn for its exit, which starts as it mounts. */
  present: boolean
  /** Starts small and clear, then grows in. */
  enter: boolean
  children: ReactNode
}) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const shown = present ? !enter || mounted : !mounted
  const motion = useMotionState(
    { opacity: shown ? 1 : 0, scale: shown ? 1 : FACE_FROM_SCALE },
    { duration: present ? FACE_IN_MS : FACE_OUT_MS, curve: EASE_OUT }
  )
  return (
    <Animated.View ref={motion.ref} style={[style, motion.style]}>
      {children}
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  more: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  moreText: { fontWeight: '500', color: colors.textMuted }
}))
