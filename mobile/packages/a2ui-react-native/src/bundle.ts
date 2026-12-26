import {
  A2UI_VERSION,
  A2UIClientBundle,
  A2UIClientDataModel,
  A2UIError,
  UserAction,
} from "./types";
import type { A2UIEngine } from "./engine";

interface InlineCatalog {
  catalogId: string;
  components?: unknown;
}

let inlineCatalogs: InlineCatalog[] = [];

export function setInlineCatalogs(catalogs: InlineCatalog[]): void {
  inlineCatalogs = catalogs;
}

export function getInlineCatalogs(): InlineCatalog[] {
  return inlineCatalogs;
}

function snapshotClientDataModel(engine: A2UIEngine): A2UIClientDataModel | undefined {
  const surfaces = engine.getSurfaces();
  const out: Record<string, Record<string, unknown>> = {};
  for (const surface of surfaces) {
    if (surface.sendDataModel) {
      out[surface.id] = surface.dataModel.get("/");
    }
  }
  if (Object.keys(out).length === 0) return undefined;
  return { version: A2UI_VERSION, surfaces: out };
}

export function buildA2UIBundle(opts: {
  action?: UserAction;
  errors?: A2UIError[];
  engine: A2UIEngine;
}): A2UIClientBundle {
  const engine = opts.engine;
  const capabilities = engine.getCapabilities();
  const bundle: A2UIClientBundle = {
    version: A2UI_VERSION,
    capabilities: {
      "v0.9": {
        supportedCatalogIds: capabilities.supportedCatalogIds,
        inlineCatalogs: inlineCatalogs as any,
      },
    },
  };
  if (opts.action) bundle.action = opts.action;
  const dm = snapshotClientDataModel(engine);
  if (dm) bundle.clientDataModel = dm;
  if (opts.errors && opts.errors.length) bundle.errors = opts.errors;
  return bundle;
}
