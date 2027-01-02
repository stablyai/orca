import type { ReactNode, RefObject } from 'react'
import { StyleSheet, View } from 'react-native'

/** A link followed to another tab, or Back from it, set as that tab is about to show. */
export type SessionStep = { kind: 'push' | 'pop'; tabId: string; at: number }

export type SessionStepStageProps = {
  tabId: string | null
  step: RefObject<SessionStep | null>
  children: ReactNode
}

/** Sessions run on the page (SessionStepStage.web.tsx); the app itself draws none. */
export function SessionStepStage({ children }: SessionStepStageProps) {
  return <View style={styles.stage}>{children}</View>
}

const styles = StyleSheet.create({ stage: { flex: 1 } })
