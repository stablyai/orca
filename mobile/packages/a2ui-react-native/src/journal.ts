import type { Envelope } from "./types";

export const DEFAULT_SURFACE_ID = "default";

export function isA2UIEnvelope(value: unknown): value is Envelope {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.version !== "v0.9") return false;
  const operationNames = [
    "createSurface",
    "updateDataModel",
    "updateComponents",
    "deleteSurface",
  ].filter((name) => name in record);
  if (operationNames.length !== 1) return false;
  const operation = record[operationNames[0]];
  if (!operation || typeof operation !== "object" || Array.isArray(operation)) {
    return false;
  }
  const operationRecord = operation as Record<string, unknown>;
  if (
    typeof operationRecord.surfaceId !== "string" ||
    !operationRecord.surfaceId.trim()
  ) {
    return false;
  }
  if (
    operationNames[0] === "createSurface" &&
    typeof operationRecord.catalogId !== "string"
  ) {
    return false;
  }
  if (
    operationNames[0] === "updateComponents" &&
    !Array.isArray(operationRecord.components)
  ) {
    return false;
  }
  return !(
    operationNames[0] === "updateDataModel" &&
    typeof operationRecord.path !== "string"
  );
}

export function parseA2UIEnvelopeArray(value: unknown): Envelope[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (!value.every(isA2UIEnvelope)) return null;
  return value;
}

export function currentSurfaceIdsFromJournal(envelopes: Envelope[]): string[] {
  const ids = new Set<string>();
  for (const envelope of envelopes) {
    if ("createSurface" in envelope) {
      const surfaceId = envelope.createSurface?.surfaceId;
      if (surfaceId) ids.add(surfaceId);
    }
    if ("deleteSurface" in envelope) {
      const surfaceId = envelope.deleteSurface?.surfaceId;
      if (surfaceId) ids.delete(surfaceId);
    }
  }
  return Array.from(ids);
}

export function affectedSurfaceIdsFromEnvelopes(envelopes: Envelope[]): string[] {
  const ids = new Set<string>();
  for (const envelope of envelopes) {
    const surfaceId = getEnvelopeSurfaceId(envelope);
    if (surfaceId) ids.add(surfaceId);
  }
  return Array.from(ids);
}

export function deletedSurfaceIdsFromEnvelopes(envelopes: Envelope[]): string[] {
  const ids = new Set<string>();
  for (const envelope of envelopes) {
    if ("deleteSurface" in envelope) {
      const surfaceId = envelope.deleteSurface?.surfaceId;
      if (surfaceId) ids.add(surfaceId);
    }
  }
  return Array.from(ids);
}

export function getEnvelopeSurfaceId(envelope: Envelope): string | null {
  if ("createSurface" in envelope) {
    return envelope.createSurface?.surfaceId ?? null;
  }
  if ("updateComponents" in envelope) {
    return envelope.updateComponents?.surfaceId ?? null;
  }
  if ("updateDataModel" in envelope) {
    return envelope.updateDataModel?.surfaceId ?? null;
  }
  if ("deleteSurface" in envelope) {
    return envelope.deleteSurface?.surfaceId ?? null;
  }
  return null;
}

export function groupEnvelopesBySurface(
  envelopes: Envelope[],
): Map<string, Envelope[]> {
  const groups = new Map<string, Envelope[]>();
  for (const envelope of envelopes) {
    const surfaceId = getEnvelopeSurfaceId(envelope) ?? DEFAULT_SURFACE_ID;
    const group = groups.get(surfaceId);
    if (group) {
      group.push(envelope);
    } else {
      groups.set(surfaceId, [envelope]);
    }
  }
  return groups;
}
