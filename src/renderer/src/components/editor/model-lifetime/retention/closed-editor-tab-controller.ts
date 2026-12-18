import { dropRenamedBufferLineEnding } from '../identity/editor-model-rename-handoff'
import {
  registerEditorViewStateOwnerResolver,
  unpinEditorViewStateOwner
} from './editor-view-state-cache'
import type { StoreApi } from 'zustand'
import type { editor } from 'monaco-editor'
import {
  liveViewOwnerKey,
  releaseClosedTabViews,
  type ViewStateStore
} from './editor-view-state-owners'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import {
  closedEditorTabOwnerKey as ownerKey,
  createFencedMonacoRegistry,
  disposeClosedEditorModels,
  disposeClosedCheckDetailsReadingCache,
  keptClosedEditorTabs,
  type ClosedEditorTab
} from './closed-editor-tab-disposal'
import { disposeRegisteredGitGraphHistory } from '../../git-graph/git-graph-disposer-registry'
import {
  hasDiffViewerModelPaths,
  type DisposableMonacoModel
} from '../../diff/monaco-view/diff-monaco-model-disposal'
import { createRetainedEditorModelTracker } from './closed-editor-tab-retained-models'
import { toEditorModelUriWith } from '../identity/editor-model-uri-core'
import { createEditorModelOwnerKeyCache } from '../identity/editor-model-owner-key-cache'
import type { EditorBufferViewIndex } from '@/store/slices/editor/buffers/editor-buffer-views'
import type { EditorBufferKeptRecords } from '@/store/slices/editor/buffers/editor-buffer-kept'
import type { EditorBufferRouteState } from '@/store/slices/editor/buffers/editor-buffer-identity-cache'

type EditorStoreState = EditorBufferRouteState &
  Partial<EditorBufferViewIndex> &
  ViewStateStore & {
    editorBufferKept?: EditorBufferKeptRecords
  }
type EditorStore = Pick<StoreApi<EditorStoreState>, 'getState' | 'subscribe'>

export function attachClosedEditorTabCleanup(
  store: EditorStore,
  bridge = editorModelRegistry,
  bootstrapClosedTabs?: readonly ClosedEditorTab[]
): () => void {
  let registry = bridge.get()
  let previousState = store.getState()
  const pendingFiles = new Map<string, ClosedEditorTab>()
  const candidateModels = new Set<editor.ITextModel>()
  let active = true
  let scheduled = false
  let generation = 0
  const { ownerKeyOf, ownerKeyReaderFor, ownerInputsEqual } =
    createEditorModelOwnerKeyCache(previousState)

  const editUri = (
    uriFactory: NonNullable<typeof registry>['Uri'],
    filePath: string,
    owner?: string
  ) => toEditorModelUriWith(uriFactory, filePath, owner)

  const schedule = (): void => {
    if (!active || scheduled) {
      return
    }
    scheduled = true
    const queuedGeneration = generation
    queueMicrotask(() => {
      if (!active || generation !== queuedGeneration) {
        return
      }
      scheduled = false
      flush()
    })
  }

  const {
    retainedModels,
    release: releaseRetainedModel,
    retain: retainModelEntry,
    clear: clearRetainedModels
  } = createRetainedEditorModelTracker(ownerKey, schedule)

  const clearPending = (): void => {
    generation += 1
    scheduled = false
    pendingFiles.clear()
    candidateModels.clear()
    clearRetainedModels()
  }

  const retainAttachedModel = (candidate: DisposableMonacoModel, file: ClosedEditorTab): void => {
    const currentRegistry = registry
    if (!currentRegistry) {
      return
    }
    retainModelEntry(
      (uriString) => currentRegistry.editor.getModel(currentRegistry.Uri.parse(uriString)),
      candidate,
      file
    )
  }

  const flush = (): void => {
    const cacheGeneration = generation
    disposeClosedCheckDetailsReadingCache(
      [...pendingFiles.values()].filter((file) => file.mode === 'check-details'),
      (file) =>
        active &&
        generation === cacheGeneration &&
        !store
          .getState()
          .openFiles.some((live) => live.id === file.id && live.mode === 'check-details')
    )
    const currentRegistry = registry
    if (!currentRegistry) {
      if (candidateModels.size === 0) {
        pendingFiles.clear()
      }
      return
    }
    const flushGeneration = generation
    let checkedState: ReturnType<EditorStore['getState']> | null = null
    let openIds = new Set<string>()
    let openEditUris = new Set<string>()
    const stillOwned = (file: ClosedEditorTab): boolean => {
      const currentState = store.getState()
      const openFiles = currentState.openFiles
      if (currentState !== checkedState) {
        checkedState = currentState
        openIds = new Set(openFiles.map((openFile) => openFile.id))
        openEditUris = new Set(
          openFiles
            .filter((openFile) => openFile.mode === 'edit')
            .map((openFile) =>
              editUri(currentRegistry.Uri, openFile.filePath, ownerKeyOf(openFile, currentState))
            )
        )
      }
      return file.mode === 'edit'
        ? openEditUris.has(editUri(currentRegistry.Uri, file.filePath, file.modelOwnerKey))
        : openIds.has(file.id)
    }
    const disposeCaptured = (
      files: ClosedEditorTab[],
      models: ReadonlySet<editor.ITextModel>
    ): void => {
      if (!currentRegistry) {
        return
      }
      disposeClosedEditorModels(
        createFencedMonacoRegistry(currentRegistry, models),
        files,
        retainAttachedModel,
        (file) => active && generation === flushGeneration && !stillOwned(file)
      )
    }

    const kept = keptClosedEditorTabs(
      pendingFiles,
      store.getState().editorBufferKept,
      currentRegistry.Uri,
      (uri) => currentRegistry.editor.getModel(currentRegistry.Uri.parse(uri)),
      candidateModels
    )
    const files = [...pendingFiles.values()].filter((file) => !stillOwned(file) && !kept.has(file))
    const models = new Set(candidateModels)
    pendingFiles.clear()
    candidateModels.clear()
    for (const [file, keptModels] of kept) {
      pendingFiles.set(ownerKey(file), file)
      keptModels.forEach((model) => candidateModels.add(model))
    }
    disposeCaptured(files, models)
    if (active && generation !== flushGeneration) {
      for (const file of files) {
        pendingFiles.set(ownerKey(file), file)
      }
      for (const model of models) {
        if (!model.isDisposed()) {
          candidateModels.add(model)
        }
      }
      schedule()
      return
    }

    for (const [model, retained] of retainedModels) {
      if (!active || generation !== flushGeneration) {
        return
      }
      if (currentRegistry?.editor.getModel(model.uri) !== model) {
        releaseRetainedModel(model)
        continue
      }
      const closedFiles = [...retained.files.values()].filter((file) => !stillOwned(file))
      if (closedFiles.length === 0) {
        releaseRetainedModel(model)
      } else if (!model.isAttachedToEditor()) {
        releaseRetainedModel(model)
        disposeCaptured(closedFiles, new Set([model]))
      }
    }
  }

  const captureDiffModels = (hasDiffOwner: boolean): void => {
    if (hasDiffOwner && registry) {
      registry.editor.getModels().forEach((model) => candidateModels.add(model))
    }
  }

  const enqueueClosedDescriptor = (
    descriptor: ClosedEditorTab,
    liveFiles: ReadonlyMap<string, OpenFile>
  ): boolean => {
    const liveFile = liveFiles.get(descriptor.id)
    if (descriptor.mode === 'git-graph' && liveFile?.mode !== 'git-graph') {
      disposeRegisteredGitGraphHistory(descriptor.id)
    }
    if (!liveFile) {
      dropRenamedBufferLineEnding(descriptor.id)
      unpinEditorViewStateOwner(descriptor.id)
    }
    pendingFiles.set(ownerKey(descriptor), descriptor)
    if ((descriptor.mode === 'edit' || descriptor.mode === 'agent-reply') && registry) {
      const model = registry.editor.getModel(
        registry.Uri.parse(editUri(registry.Uri, descriptor.filePath, descriptor.modelOwnerKey))
      )
      if (model) {
        candidateModels.add(model)
      }
    }
    if (descriptor.mode === 'edit' && hasDiffViewerModelPaths(descriptor.id)) {
      const diffDesc: ClosedEditorTab = {
        id: descriptor.id,
        mode: 'diff',
        filePath: descriptor.filePath
      }
      pendingFiles.set(ownerKey(diffDesc), diffDesc)
      return true
    }
    return descriptor.mode === 'diff'
  }

  const handleStateChange = (currentState: EditorStoreState): void => {
    const openFiles = currentState.openFiles
    const closedState = previousState
    previousState = currentState
    releaseClosedTabViews(closedState.unifiedTabsByWorktree, currentState)
    if (
      openFiles === closedState.openFiles &&
      currentState.editorBufferKept === closedState.editorBufferKept &&
      ownerInputsEqual(currentState, closedState)
    ) {
      return
    }
    const priorOwnerOf = ownerKeyReaderFor(closedState)
    const liveFiles = new Map(openFiles.map((file) => [file.id, file]))
    let removed = false
    let removedDiffOwner = false
    for (const file of closedState.openFiles) {
      const liveFile = liveFiles.get(file.id)
      if (
        liveFile &&
        liveFile.mode === file.mode &&
        liveFile.filePath === file.filePath &&
        (file.mode !== 'edit' || ownerKeyOf(liveFile, currentState) === priorOwnerOf(file))
      ) {
        continue
      }
      removed = true
      const desc = {
        id: file.id,
        mode: file.mode,
        filePath: file.filePath,
        modelOwnerKey: priorOwnerOf(file)
      }
      removedDiffOwner = enqueueClosedDescriptor(desc, liveFiles) || removedDiffOwner
    }
    captureDiffModels(removedDiffOwner)
    const keptChanged = currentState.editorBufferKept !== closedState.editorBufferKept
    if (removed || retainedModels.size > 0 || (keptChanged && pendingFiles.size > 0)) {
      schedule()
    }
  }

  const unregisterOwnerResolver = registerEditorViewStateOwnerResolver((owner) =>
    liveViewOwnerKey(store.getState(), owner)
  )
  const unsubscribe = store.subscribe(() => handleStateChange(store.getState()))
  if (bootstrapClosedTabs?.length) {
    const liveFiles = new Map(store.getState().openFiles.map((file) => [file.id, file]))
    captureDiffModels(
      bootstrapClosedTabs.reduce((f, d) => enqueueClosedDescriptor(d, liveFiles) || f, false)
    )
    schedule()
  }
  const unsubscribeRegistry = bridge.subscribe(() => {
    // Registry notifications invalidate callbacks, not custody of captured models.
    generation += 1
    scheduled = false
    registry = bridge.get()
    if (pendingFiles.size > 0 || retainedModels.size > 0) {
      schedule()
    }
  })
  return () => {
    active = false
    unregisterOwnerResolver()
    unsubscribe()
    unsubscribeRegistry()
    clearPending()
  }
}
