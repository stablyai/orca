import { JsonObject } from '../transport/rpc-types';

export function asJsonObject(value: Object | undefined | null): JsonObject | null {
  if (value === undefined || value === null || typeof value !== 'object') {
    return null;
  }
  return value as JsonObject;
}

export function getString(obj: JsonObject, key: string): string | null {
  const value = obj[key];
  if (typeof value === 'string') {
    return value as string;
  }
  return null;
}

export function getNumber(obj: JsonObject, key: string): number | null {
  const value = obj[key];
  if (typeof value === 'number') {
    return value as number;
  }
  return null;
}

export function getBoolean(obj: JsonObject, key: string): boolean | null {
  const value = obj[key];
  if (typeof value === 'boolean') {
    return value as boolean;
  }
  return null;
}

export function getStringArray(obj: JsonObject, key: string): string[] | null {
  const value = obj[key];
  if (!Array.isArray(value)) {
    return null;
  }
  const items = value as Object[];
  const result: string[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (typeof item === 'string') {
      result.push(item as string);
    }
  }
  return result;
}

export function getObject(obj: JsonObject, key: string): JsonObject | null {
  return asJsonObject(obj[key]);
}
