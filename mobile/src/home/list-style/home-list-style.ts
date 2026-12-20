import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useSyncExternalStore } from 'react'
import { Platform } from 'react-native'
import { reportHomeListStyleEvent } from './home-list-style-telemetry'

/** Classic is today's dense rows; Simple is the one-line rows Sessions and Workspaces share. */
export type HomeListStyle = 'classic' | 'simple'

/** How a phone came to its style; telemetry keeps the groups apart. */
export type HomeListStyleCohort = 'new_default' | 'opted_in' | 'classic'

export type HomeListStyleState = Readonly<{
  style: HomeListStyle
  cohort: HomeListStyleCohort
  /** The one-time "Try the simpler list" note was answered. */
  introDone: boolean
}>

export const HOME_LIST_STYLE_KEY = 'orca:homeListStyle:v1'

// Until the boot read lands, draw Classic: an existing install must never flash the new rows.
const UNRESOLVED: HomeListStyleState = { style: 'classic', cohort: 'classic', introDone: true }

let current: HomeListStyleState = UNRESOLVED
let resolved = false
let revision = 0
const listeners = new Set<() => void>()

function publish(next: HomeListStyleState): void {
  current = next
  for (const listener of listeners) {
    listener()
  }
}

function decode(raw: string | null): HomeListStyleState | null {
  if (!raw) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return null
    }
    const style = 'style' in parsed ? parsed.style : undefined
    const cohort = 'cohort' in parsed ? parsed.cohort : undefined
    const introDone = 'introDone' in parsed ? parsed.introDone : undefined
    if (style !== 'classic' && style !== 'simple') {
      return null
    }
    return {
      style,
      cohort:
        cohort === 'new_default' || cohort === 'opted_in' || cohort === 'classic'
          ? cohort
          : style === 'simple'
            ? 'opted_in'
            : 'classic',
      introDone: introDone === true
    }
  } catch {
    return null
  }
}

/** A phone with no paired computer yet is a fresh install: it starts on Simple. */
function hasStoredHosts(raw: string | null): boolean {
  if (!raw) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.length > 0
  } catch {
    // Unreadable host storage belongs to an existing install; keep it on Classic.
    return true
  }
}

function persist(next: HomeListStyleState): void {
  void AsyncStorage.setItem(HOME_LIST_STYLE_KEY, JSON.stringify(next)).catch(() => undefined)
}

/** Takes the boot batch's reads of the saved style and the paired hosts, before any pairing. */
export function seedHomeListStyle(
  read: Promise<{ saved: string | null; hosts: string | null }>
): void {
  void read.then(
    ({ saved, hosts }) => {
      if (revision !== 0) {
        return
      }
      resolved = true
      const stored = decode(saved)
      if (stored) {
        publish(stored)
        return
      }
      const fresh = !hasStoredHosts(hosts)
      const next: HomeListStyleState = fresh
        ? { style: 'simple', cohort: 'new_default', introDone: true }
        : { style: 'classic', cohort: 'classic', introDone: false }
      publish(next)
      persist(next)
    },
    () => {
      resolved = true
    }
  )
}

export function setHomeListStyle(style: HomeListStyle, source: 'intro_note' | 'options'): void {
  if (style === current.style) {
    return
  }
  revision += 1
  resolved = true
  const next: HomeListStyleState = {
    style,
    // A phone that left Simple and came back chose it; only a fresh install keeps new_default.
    cohort: style === 'simple' ? 'opted_in' : 'classic',
    introDone: true
  }
  publish(next)
  persist(next)
  reportHomeListStyleEvent({ event: 'changed', style, source })
}

export function finishHomeListStyleIntro(): void {
  if (current.introDone) {
    return
  }
  revision += 1
  const next = { ...current, introDone: true }
  publish(next)
  persist(next)
}

export function getHomeListStyleState(): HomeListStyleState {
  return current
}

export function isHomeListStyleResolved(): boolean {
  return resolved
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const read = (): HomeListStyleState => current

// A computer's page gets the phone's saved choice in its init storage; it never decides a default itself.
let pageReadStarted = false
function readSavedOnPage(): void {
  if (pageReadStarted || resolved || Platform.OS !== 'web') {
    return
  }
  pageReadStarted = true
  void AsyncStorage.getItem(HOME_LIST_STYLE_KEY).then(
    (raw) => {
      const stored = decode(raw)
      if (stored && revision === 0) {
        resolved = true
        publish(stored)
      }
    },
    () => undefined
  )
}

export function useHomeListStyleState(): HomeListStyleState {
  useEffect(readSavedOnPage, [])
  return useSyncExternalStore(subscribe, read, read)
}

export function useHomeListSimple(): boolean {
  return useHomeListStyleState().style === 'simple'
}
