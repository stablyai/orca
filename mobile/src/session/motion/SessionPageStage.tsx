import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import type { SessionPageMotion } from './use-session-page-motion'

export type SessionPageStageProps = {
  motion: SessionPageMotion
  tabId: string | null
  /** An agent's tab shown as its chat or its terminal. */
  view: 'chat' | 'tab'
  /** A tab still on its way stands in for `tabId`. */
  opening: boolean
  children: ReactNode
}

/** Sessions run on the page (SessionPageStage.web.tsx); the app itself draws none. */
export function SessionPageStage({ children }: SessionPageStageProps) {
  return <View style={styles.stage}>{children}</View>
}

const styles = StyleSheet.create({ stage: { flex: 1, minHeight: 0 } })
