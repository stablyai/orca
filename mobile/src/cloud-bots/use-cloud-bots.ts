import { useQuery } from '@tanstack/react-query'
import { useRef } from 'react'
import type { RunBoard } from '../../../src/shared/cloud-bots/cloud-bots-board-wire'
import type { CloudEnrollment } from '../cloud/cloud-device-identity'
import { forgetAllCloudAccess, useCloudHostRemoval } from '../cloud/cloud-session'
import { useScreenFocused } from '../cloud/use-cloud-workspaces'
import { cloudBotsFailureOf, loadCloudBotsCaller, type CloudBotsCall } from './cloud-bots-gateway'
import { isTerminalPhase } from './cloud-bots-display'
import { boardPollMs } from './cloud-bots-poll'

// React Query reads of cloud bots. Every read polls only while its screen is on top, and a 401
// (this phone's session was revoked or expired) drops all cloud access, as cloud workspaces do.

const BOARD_WAIT_MS = 25_000

export const cloudBotsKeys = {
  all: (sessionId: string | null) => ['orca-cloud', 'bots', sessionId] as const,
  runs: (sessionId: string | null, filter: { botId?: string; needsMe?: boolean }) =>
    [
      'orca-cloud',
      'bots',
      sessionId,
      'runs',
      filter.botId ?? null,
      filter.needsMe ?? false
    ] as const,
  run: (sessionId: string | null, runId: string) =>
    ['orca-cloud', 'bots', sessionId, 'run', runId] as const,
  board: (sessionId: string | null, runId: string) =>
    ['orca-cloud', 'bots', sessionId, 'board', runId] as const,
  needsYou: (sessionId: string | null) => ['orca-cloud', 'bots', sessionId, 'needs-you'] as const,
  bot: (sessionId: string | null, botId: string) =>
    ['orca-cloud', 'bots', sessionId, 'bot', botId] as const,
  link: (sessionId: string | null, token: string) =>
    ['orca-cloud', 'bots', sessionId, 'link', token] as const
}

/** Runs one call as this phone; tests inject `load` with a fake gateway. */
export function useCloudBotsRequest(
  load: () => Promise<CloudBotsCall | null> = loadCloudBotsCaller
) {
  const removal = useCloudHostRemoval()
  return async <T>(work: (call: CloudBotsCall) => Promise<T>): Promise<T | null> => {
    const call = await load()
    if (!call) {
      return null
    }
    try {
      return await work(call)
    } catch (error) {
      if (cloudBotsFailureOf(error)?.status === 401) {
        await forgetAllCloudAccess(removal)
      }
      throw error
    }
  }
}

type Enrollment = CloudEnrollment | null | undefined

const sessionOf = (enrollment: Enrollment) => enrollment?.deviceSessionId ?? null

/** A 403 or 404: the caller may not see this (a private run, a lost grant) or it no longer exists. */
export const isRefusal = (error: unknown) => {
  const status = cloudBotsFailureOf(error)?.status
  return status === 403 || status === 404
}

/** Never retry a refusal: a 403 or 404 doesn't change by asking again. */
const retryUnlessRefused = (count: number, error: unknown) => {
  const status = cloudBotsFailureOf(error)?.status
  return (status === null || status === undefined || status >= 500) && count < 2
}

export function useCloudBots(enrollment: Enrollment) {
  const request = useCloudBotsRequest()
  const focused = useScreenFocused()
  return useQuery({
    queryKey: cloudBotsKeys.all(sessionOf(enrollment)),
    enabled: sessionOf(enrollment) !== null,
    queryFn: async ({ signal }) =>
      (await request((call) => call('listBots', {}, { signal })))?.bots ?? [],
    // Cloud bots off for this team (404) or no access (403): don't keep asking while Home is open.
    refetchInterval: (query) => (focused && !isRefusal(query.state.error) ? 60_000 : false),
    retry: retryUnlessRefused,
    staleTime: 10_000
  })
}

export function useCloudBot(enrollment: Enrollment, botId: string) {
  const request = useCloudBotsRequest()
  return useQuery({
    queryKey: cloudBotsKeys.bot(sessionOf(enrollment), botId),
    enabled: sessionOf(enrollment) !== null,
    queryFn: ({ signal }) => request((call) => call('getBot', { botId }, { signal })),
    retry: retryUnlessRefused
  })
}

export function useCloudBotRuns(
  enrollment: Enrollment,
  filter: { botId?: string; needsMe?: boolean },
  options: { enabled?: boolean } = {}
) {
  const request = useCloudBotsRequest()
  const focused = useScreenFocused()
  return useQuery({
    queryKey: cloudBotsKeys.runs(sessionOf(enrollment), filter),
    enabled: sessionOf(enrollment) !== null && options.enabled !== false,
    queryFn: async ({ signal }) =>
      (
        await request((call) =>
          call(
            'listRuns',
            {
              ...(filter.botId ? { botId: filter.botId } : {}),
              ...(filter.needsMe ? { needsMe: true } : {}),
              limit: 50
            },
            { signal }
          )
        )
      )?.runs ?? [],
    refetchInterval: focused ? 20_000 : false,
    retry: retryUnlessRefused
  })
}

export function useCloudBotsNeedsYou(enrollment: Enrollment) {
  const request = useCloudBotsRequest()
  const focused = useScreenFocused()
  return useQuery({
    queryKey: cloudBotsKeys.needsYou(sessionOf(enrollment)),
    enabled: sessionOf(enrollment) !== null,
    queryFn: async ({ signal }) =>
      (await request((call) => call('needsYou', {}, { signal })))?.items ?? [],
    refetchInterval: focused ? 20_000 : false,
    retry: retryUnlessRefused
  })
}

export function useCloudBotRun(enrollment: Enrollment, runId: string) {
  const request = useCloudBotsRequest()
  const focused = useScreenFocused()
  return useQuery({
    queryKey: cloudBotsKeys.run(sessionOf(enrollment), runId),
    enabled: sessionOf(enrollment) !== null,
    queryFn: ({ signal }) => request((call) => call('getRun', { runId }, { signal })),
    refetchInterval: (query) =>
      focused &&
      query.state.data &&
      !isRefusal(query.state.error) &&
      !isTerminalPhase(query.state.data.phase)
        ? 10_000
        : false,
    retry: retryUnlessRefused
  })
}

/**
 * The swarm board as a long poll: each answer comes when the board's version passes the last one
 * seen (or after 25 s), so a live run updates promptly without a tight loop. Off once the run is
 * over or another screen is on top.
 */
export function useCloudBotBoard(enrollment: Enrollment, runId: string, live: boolean) {
  const request = useCloudBotsRequest()
  const focused = useScreenFocused()
  const version = useRef<number | undefined>(undefined)
  return useQuery<RunBoard | null>({
    queryKey: cloudBotsKeys.board(sessionOf(enrollment), runId),
    enabled: sessionOf(enrollment) !== null,
    queryFn: async ({ signal }) => {
      const after = version.current
      const board = await request((call) =>
        call(
          'getBoard',
          { runId, ...(after !== undefined && live ? { after, waitMs: BOARD_WAIT_MS } : {}) },
          { signal }
        )
      )
      version.current = board?.version
      return board
    },
    // A tick while a poll is in flight joins it (React Query dedupes), so this is the gap between polls.
    refetchInterval: (query) =>
      boardPollMs({ focused, live, status: cloudBotsFailureOf(query.state.error)?.status }),
    retry: retryUnlessRefused
  })
}

/** A run link's run, resolved as this phone. The server checks `inspect`; a refusal isn't retried. */
export function useCloudBotRunLink(enrollment: Enrollment, token: string | null) {
  const request = useCloudBotsRequest()
  return useQuery({
    queryKey: cloudBotsKeys.link(sessionOf(enrollment), token ?? ''),
    enabled: sessionOf(enrollment) !== null && token !== null,
    queryFn: ({ signal }) =>
      request((call) => call('resolveRunLink', { token: token ?? '' }, { signal })),
    retry: retryUnlessRefused,
    // One answer per open: a link is resolved again when opened again, never served from memory later.
    gcTime: 0
  })
}
