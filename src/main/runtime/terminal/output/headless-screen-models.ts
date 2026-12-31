import { resolveTerminalInlineImagesEnabled } from '#shared/terminal/images/terminal-inline-images-settings'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import type { HeadlessScreensDeps } from './headless-screens-contract'
import { HeadlessTerminalLiveOutput } from './headless-terminal-live-output'
import { HeadlessTerminalModels } from './headless-terminal-models'
import { HeadlessTerminalReplacement } from './headless-terminal-replacement'
import { HeadlessTerminalRetention } from './headless-terminal-retention'
import { HeadlessTerminalSeeds } from './headless-terminal-seeds'
import { HeadlessScreenSeedSignals } from './headless-screen-seed-signals'
import { ProviderTerminalBuffers } from './provider-terminal-buffers'
import { TerminalScreens } from './terminal-screens'
import { TrustDialogStatusObserver } from './trust-dialog-status-observer'

export type HeadlessScreenState = {
  readonly live: Map<string, RuntimeHeadlessTerminal>
  /** PTYs whose model holds only part of the terminal, so the provider's own copy counts. */
  readonly providerPreferred: Set<string>
  prefersProvider(ptyId: string): boolean
  /** One hydration per PTY: `pending` queues live writes behind it, `done` includes skipped ones. */
  readonly hydration: Map<string, 'pending' | 'done'>
}

/** What fills the screen models of `HeadlessScreensPart`: the provider, saved history and live output. */
export function createHeadlessScreenModels(deps: HeadlessScreensDeps, state: HeadlessScreenState) {
  const { host, records, ptyHost, output, agents, views, workers, ingestion } = deps
  const getPty = (ptyId: string) => records.ptysById.get(ptyId)
  const getController = () => ptyHost.ptyController
  const getSize = (ptyId: string) => ptyHost.getTerminalSize(ptyId)
  const getOutputSequence = (ptyId: string) => output.getPtyOutputSequence(ptyId)
  const getLifecycleGeneration = (ptyId: string) => records.ptyGenerations.of(ptyId)
  const isCurrentGeneration = (ptyId: string, generation: number) =>
    records.ptyGenerations.isCurrent(ptyId, generation)

  const providerBuffers = new ProviderTerminalBuffers({
    getController,
    getLifecycleGeneration,
    isCurrentGeneration,
    adoptModeTracker: (ptyId, tracker) => output.adoptModeTracker(ptyId, tracker),
    translateSequence: (ptyId, value) => output.outputSequences.translateSnapshot(ptyId, { value }),
    getOutputSequence,
    preferTrackedLastTitle: (ptyId, snapshot) =>
      records.terminalTitles.preferForSnapshot(ptyId, snapshot)
  })

  const terminalScreens = new TerminalScreens(
    {
      getModel: (ptyId) => state.live.get(ptyId),
      prefersProvider: state.prefersProvider,
      isHydrating: (ptyId) => state.hydration.get(ptyId) === 'pending',
      getTrackedMode: (ptyId) => output.modeTrackerOf(ptyId),
      getLifecycleGeneration,
      isCurrentGeneration,
      getOutputSequence,
      getSize
    },
    providerBuffers
  )

  const headlessRetention = new HeadlessTerminalRetention(
    state.live,
    state.hydration,
    (ptyId) => getPty(ptyId)?.connected === true
  )

  const headlessModels = new HeadlessTerminalModels(
    {
      getPty,
      getWslDistro: (ptyId) => ptyHost.wslDistroOf(ptyId),
      getController,
      getScrollbackRows: () => host.inputs.headlessTerminalScrollbackRows,
      rendersInlineImages: () =>
        resolveTerminalInlineImagesEnabled(host.store?.getSettings().terminalInlineImages),
      getSize,
      getLifecycleGeneration,
      forwardsQueryReply: (ptyId, reply) => views().shouldForwardTerminalQueryReply(ptyId, reply),
      scanProviderModes: (ptyId, data) => output.scanProviderModeTrackers(ptyId, data)
    },
    state.live
  )

  const seedSignals = new HeadlessScreenSeedSignals()
  const screenSeeded = (ptyId: string) => seedSignals.notify(ptyId)

  const headlessReplacement = new HeadlessTerminalReplacement(
    headlessModels,
    headlessRetention,
    state.providerPreferred,
    providerBuffers,
    records.terminalCwds,
    getLifecycleGeneration,
    screenSeeded
  )

  const headlessSeeds = new HeadlessTerminalSeeds(
    {
      hydration: state.hydration,
      providerPreferred: state.providerPreferred,
      getController,
      getOutputSequence,
      recordOutput: (ptyId, data) => {
        records.terminalCwds.recordOutput(ptyId, data)
        output.recentPtyOutputs.append(ptyId, data)
      },
      getTrackedTitle: (ptyId) => records.terminalTitles.raw(ptyId),
      applySeededTitle: (ptyId, title) => ingestion().seededTitles.apply(ptyId, title),
      screenSeeded
    },
    headlessModels,
    headlessRetention
  )

  const trustDialogStatus = new TrustDialogStatusObserver({
    getPaneAgent: (ptyId) => agents().getPaneAgentForTuiIdle(ptyId),
    refreshForegroundAgent: (ptyId) => agents().ptyForegroundAgent.refresh(ptyId),
    readLaunchedAgentForeground: (ptyId, agent) =>
      agents().readLaunchedAgentForeground(ptyId, agent),
    getEmulator: (ptyId) => {
      const emulator = records.ptysById.has(ptyId) ? state.live.get(ptyId)?.emulator : undefined
      return emulator?.hasWriteGap ? undefined : emulator
    },
    readStatus: (ptyId) => {
      const pty = getPty(ptyId)
      return pty ? agents().readPtyAgentStatusRow(ptyId, pty) : undefined
    },
    publish: (ptyId, payload) =>
      output.agentStatusPublisher.publish(
        ptyId,
        { cleanData: '', payloads: [payload], lastPayloadCleanOffset: null },
        undefined,
        false
      )
  })

  const headlessLiveOutput = new HeadlessTerminalLiveOutput(
    {
      getPty,
      getSpawnCommand: (ptyId) => records.spawnCommandOf(ptyId),
      readStatusRow: (ptyId, pty) => agents().readPtyAgentStatusRow(ptyId, pty),
      settleLostAgentSession: (ptyId) => workers().settleLostAgentSession(ptyId),
      publishStatus: (ptyId, chunk) => output.agentStatusPublisher.publish(ptyId, chunk)
    },
    headlessModels,
    trustDialogStatus
  )

  return {
    providerBuffers,
    terminalScreens,
    headlessRetention,
    headlessModels,
    headlessReplacement,
    headlessSeeds,
    seedSignals,
    trustDialogStatus,
    headlessLiveOutput
  }
}

export type HeadlessScreenModels = ReturnType<typeof createHeadlessScreenModels>
