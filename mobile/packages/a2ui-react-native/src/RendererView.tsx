import React, { useEffect, useMemo, useRef } from "react";
import { View } from "react-native";

import { A2UIEngineProvider } from "./EngineContext";
import { A2UIRenderer, type ActionHandler } from "./Renderer";
import { createA2UIEngine, type A2UIEngine } from "./engine";
import {
  currentSurfaceIdsFromJournal,
  groupEnvelopesBySurface,
} from "./journal";
import type { Envelope } from "./types";

export interface A2UIRendererViewProps {
  engine?: A2UIEngine;
  envelopes?: Envelope[];
  surfaceId?: string;
  onAction?: ActionHandler;
}

function useStableEngine(engine?: A2UIEngine): A2UIEngine {
  const engineRef = useRef<A2UIEngine | null>(null);
  if (engine) return engine;
  if (!engineRef.current) {
    engineRef.current = createA2UIEngine();
  }
  return engineRef.current;
}

// Suppress an already-applied create without suppressing a create that follows a delete: the
// walk tracks the surface's live status through the batch, in order.
function keepCreatesAfterDelete(
  engine: A2UIEngine,
  groupSurfaceId: string,
  envelopes: Envelope[]
): Envelope[] {
  let exists = engine.getSurface(groupSurfaceId) !== undefined;
  return envelopes.filter((envelope) => {
    if ("createSurface" in envelope) {
      if (exists) return false;
      exists = true;
      return true;
    }
    if ("deleteSurface" in envelope) {
      exists = false;
    }
    return true;
  });
}

export function A2UIRendererView({
  engine,
  envelopes,
  surfaceId,
  onAction,
}: A2UIRendererViewProps) {
  const activeEngine = useStableEngine(engine);
  // The engine identity travels with the hash: a replacement engine must re-ingest the same
  // envelopes, an unchanged one must not re-ingest them.
  const lastAppliedRef = useRef<{ engine: A2UIEngine; hash: string } | null>(null);
  const surfaces = useMemo(() => {
    if (surfaceId) return [surfaceId];
    if (!envelopes?.length) return [];
    return currentSurfaceIdsFromJournal(envelopes);
  }, [envelopes, surfaceId]);

  useEffect(() => {
    if (!envelopes?.length) return;
    const envelopeHash = JSON.stringify(envelopes);
    const last = lastAppliedRef.current;
    if (last !== null && last.engine === activeEngine && last.hash === envelopeHash) return;
    lastAppliedRef.current = { engine: activeEngine, hash: envelopeHash };

    if (surfaceId) {
      // One surface selected: its own group, so a create of another surface in the batch cannot
      // spend the shared exists flag and drop this surface's create.
      var group = groupEnvelopesBySurface(envelopes).get(surfaceId) || [];
      var nextGroup = keepCreatesAfterDelete(activeEngine, surfaceId, group);
      if (nextGroup.length) {
        activeEngine.applyEnvelopes(nextGroup);
      }
      return;
    }

    const grouped = groupEnvelopesBySurface(envelopes);
    for (const [groupSurfaceId, group] of grouped) {
      const nextGroup = keepCreatesAfterDelete(activeEngine, groupSurfaceId, group);
      if (nextGroup.length) {
        activeEngine.applyEnvelopes(nextGroup);
      }
    }
  }, [activeEngine, envelopes, surfaceId]);

  return (
    <A2UIEngineProvider engine={activeEngine}>
      <View collapsable={false} style={{ width: "100%" }}>
        {surfaces.map((id) => (
          <A2UIRenderer key={id} surfaceId={id} onAction={onAction} />
        ))}
      </View>
    </A2UIEngineProvider>
  );
}
