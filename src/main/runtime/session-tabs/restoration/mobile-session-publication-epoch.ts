import { isHeadlessBuiltPublication } from '../publication/mobile-session-snapshot-equality'

const HEADLESS_MERGE = ':headless-merge:'

export function isHeadlessPublication(publicationEpoch: string): boolean {
  return (
    publicationEpoch.startsWith('headless:') ||
    publicationEpoch.startsWith('headless-hydrated:') ||
    publicationEpoch.includes(HEADLESS_MERGE)
  )
}

/** The epoch without merge suffixes: it names the publisher generation, so repeated merges keep it.
 *  Content changes use snapshotVersion; content hashes here would oscillate identity and fence later rows. */
export function basePublicationEpoch(publicationEpoch: string): string {
  return publicationEpoch.split(HEADLESS_MERGE)[0]
}

// Headless publications re-stamp on page retirement; renderer publications keep their publisher epoch.
export function publicationEpochAfterHeadlessBrowserClose(publicationEpoch: string): string {
  return isHeadlessBuiltPublication(publicationEpoch)
    ? `headless:${Date.now().toString(36)}`
    : basePublicationEpoch(publicationEpoch)
}
