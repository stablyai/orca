import React, { useEffect, useMemo, useRef } from "react";
import { View } from "react-native";

import { A2UIEngineProvider } from "./EngineContext";
import { A2UIRenderer, type ActionHandler } from "./Renderer";
import { createA2UIEngine, type A2UIEngine } from "./engine";
import {
  currentSurfaceIdsFromJournal,
  getEnvelopeSurfaceId,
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

export function A2UIRendererView({
  engine,
  envelopes,
  surfaceId,
  onAction,
}: A2UIRendererViewProps) {
  const activeEngine = useStableEngine(engine);
  const lastEnvelopeHashRef = useRef<string>("");
  const surfaces = useMemo(() => {
    if (surfaceId) return [surfaceId];
    if (!envelopes?.length) return [];
    return currentSurfaceIdsFromJournal(envelopes);
  }, [envelopes, surfaceId]);

  useEffect(() => {
    if (!envelopes?.length) return;
    const envelopeHash = JSON.stringify(envelopes);
    if (envelopeHash === lastEnvelopeHashRef.current) return;
    lastEnvelopeHashRef.current = envelopeHash;

    if (surfaceId) {
      const nextEnvelopes = activeEngine.getSurface(surfaceId)
        ? envelopes.filter((envelope) => !("createSurface" in envelope))
        : envelopes;
      if (nextEnvelopes.length) {
        activeEngine.applyEnvelopes(nextEnvelopes);
      }
      return;
    }

    const grouped = groupEnvelopesBySurface(envelopes);
    for (const [groupSurfaceId, group] of grouped) {
      const nextGroup = activeEngine.getSurface(groupSurfaceId)
        ? group.filter((envelope) => {
            if (!("createSurface" in envelope)) return true;
            return getEnvelopeSurfaceId(envelope) !== groupSurfaceId;
          })
        : group;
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
