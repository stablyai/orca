import {
  createContext,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import type { A2UIEngine, A2UIEngineSnapshot } from "./engine";

const A2UIEngineContext = createContext<A2UIEngine | null>(null);

export function A2UIEngineProvider({
  engine,
  children,
}: {
  engine: A2UIEngine;
  children: ReactNode;
}) {
  return (
    <A2UIEngineContext.Provider value={engine}>
      {children}
    </A2UIEngineContext.Provider>
  );
}

export function useA2UIEngine(): A2UIEngine {
  const engine = useContext(A2UIEngineContext);
  if (!engine) {
    throw new Error("A2UIRenderer must be rendered inside A2UIEngineProvider.");
  }
  return engine;
}

export function useA2UIEngineSnapshot(): A2UIEngineSnapshot {
  const engine = useA2UIEngine();
  return useSyncExternalStore(engine.subscribe, engine.getSnapshot);
}

export function useA2UIVersion(): number {
  return useA2UIEngineSnapshot().version;
}

export function useA2UIErrors() {
  return useA2UIEngineSnapshot().errors;
}

export function useA2UISurface(surfaceId: string) {
  const snapshot = useA2UIEngineSnapshot();
  return snapshot.surfaces.get(surfaceId);
}
