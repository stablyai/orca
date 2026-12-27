import {
  Catalog,
  MessageProcessor,
  type SurfaceModel,
} from "@a2ui/web_core/v0_9";

import { basicCatalog } from "./basicCatalog";
import { genuiCatalog } from "./genuiCatalog";
import {
  getGenUICatalogCapabilities,
  type A2UICatalogCapabilities,
} from "./catalogCapabilities";
import type { ReactComponentImplementation } from "./adapter";
import type { A2UIError, Envelope, UserAction } from "./types";

export type A2UIEngineListener = () => void;

export interface A2UIEngineOptions {
  catalogs?: Catalog<ReactComponentImplementation>[];
  onUserAction?: (action: UserAction) => void;
}

export interface A2UIEngineSnapshot {
  version: number;
  errors: A2UIError[];
  surfaceIds: string[];
  surfaces: Map<string, SurfaceModel<ReactComponentImplementation>>;
}

export interface A2UIEngine {
  applyEnvelope: (env: Envelope) => void;
  applyEnvelopes: (envelopes: Envelope[]) => void;
  drainErrors: () => A2UIError[];
  getErrors: () => A2UIError[];
  getSnapshot: () => A2UIEngineSnapshot;
  getCapabilities: () => A2UICatalogCapabilities;
  getSurface: (id: string) => SurfaceModel<ReactComponentImplementation> | undefined;
  getSurfaces: () => SurfaceModel<ReactComponentImplementation>[];
  pushError: (err: A2UIError) => void;
  pushErrors: (errs: A2UIError[]) => void;
  reset: () => void;
  setActionHandler: (handler?: (action: UserAction) => void) => void;
  subscribe: (listener: A2UIEngineListener) => () => void;
}

function normalizeAction(action: unknown): UserAction {
  const raw = action && typeof action === "object" ? (action as Record<string, unknown>) : {};
  return {
    name: typeof raw.name === "string" ? raw.name : "unknown",
    surfaceId: typeof raw.surfaceId === "string" ? raw.surfaceId : "default",
    sourceComponentId:
      typeof raw.sourceComponentId === "string" ? raw.sourceComponentId : undefined,
    context: raw.context,
    timestamp:
      typeof raw.timestamp === "string" ? raw.timestamp : new Date().toISOString(),
  } as UserAction;
}

function normalizeSurfaceError(surfaceId: string, error: unknown): A2UIError {
  const raw = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  return {
    code: typeof raw.code === "string" ? raw.code : "SURFACE_ERROR",
    surfaceId: typeof raw.surfaceId === "string" ? raw.surfaceId : surfaceId,
    path: typeof raw.path === "string" ? raw.path : undefined,
    message:
      typeof raw.message === "string"
        ? raw.message
        : error instanceof Error
        ? error.message
        : String(error),
    details: raw.details,
  };
}

export function createA2UIEngine({
  catalogs = [basicCatalog, genuiCatalog],
  onUserAction,
}: A2UIEngineOptions = {}): A2UIEngine {
  let actionHandler = onUserAction;
  let version = 0;
  let errors: A2UIError[] = [];
  let processorDisposers: (() => void)[] = [];
  let processor = createProcessor();
  let snapshot = buildSnapshot();
  const listeners = new Set<A2UIEngineListener>();

  function createProcessor() {
    const nextProcessor = new MessageProcessor<ReactComponentImplementation>(
      catalogs,
      (action: unknown) => {
        actionHandler?.(normalizeAction(action));
      },
    );
    wireProcessor(nextProcessor);
    return nextProcessor;
  }

  function wireProcessor(nextProcessor: MessageProcessor<ReactComponentImplementation>) {
    const surfaceCreatedSub = nextProcessor.onSurfaceCreated((surface) => {
      subscribeSurfaceErrors(surface);
    });
    processorDisposers.push(() => surfaceCreatedSub.unsubscribe());
    for (const surface of nextProcessor.model.surfacesMap.values()) {
      subscribeSurfaceErrors(surface);
    }
  }

  function subscribeSurfaceErrors(surface: SurfaceModel<ReactComponentImplementation>) {
    const errorSub = surface.onError.subscribe((error: unknown) => {
      pushError(normalizeSurfaceError(surface.id, error));
    });
    processorDisposers.push(() => errorSub.unsubscribe());
  }

  function disposeProcessorSubscriptions() {
    for (const dispose of processorDisposers.splice(0)) {
      dispose();
    }
  }

  function emit() {
    version += 1;
    snapshot = buildSnapshot();
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function buildSnapshot(): A2UIEngineSnapshot {
    const surfaces = new Map(processor.model.surfacesMap);
    return {
      version,
      errors,
      surfaceIds: Array.from(surfaces.keys()),
      surfaces,
    };
  }

  function pushError(err: A2UIError) {
    errors = [...errors, err];
    emit();
  }

  const engine: A2UIEngine = {
    applyEnvelope(env) {
      try {
        processor.processMessages([env as never]);
        emit();
      } catch (err) {
        pushError({
          code: "PROCESS_ERROR",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },

    applyEnvelopes(envelopes) {
      try {
        processor.processMessages(envelopes as never[]);
        emit();
      } catch (err) {
        pushError({
          code: "PROCESS_ERROR",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },

    drainErrors() {
      const out = errors;
      if (errors.length) {
        errors = [];
        emit();
      }
      return out;
    },

    getErrors() {
      return errors;
    },

    getSnapshot() {
      return snapshot;
    },

    getCapabilities() {
      // The catalogs this engine was configured with, not the GenUI defaults a bare
      // getGenUICatalogCapabilities() would advertise.
      return {
        ...getGenUICatalogCapabilities(),
        supportedCatalogIds: catalogs.map((catalog) => catalog.id),
      };
    },

    getSurface(id) {
      return processor.model.getSurface(id);
    },

    getSurfaces() {
      return Array.from(processor.model.surfacesMap.values());
    },

    pushError,

    pushErrors(errs) {
      if (!errs.length) return;
      errors = [...errors, ...errs];
      emit();
    },

    reset() {
      disposeProcessorSubscriptions();
      processor.model.dispose();
      processor = createProcessor();
      errors = [];
      emit();
    },

    setActionHandler(handler) {
      actionHandler = handler;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return engine;
}
