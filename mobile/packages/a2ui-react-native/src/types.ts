import type {
  A2uiMessage,
  A2uiClientAction,
  A2uiClientCapabilities,
  A2uiClientDataModel as A2uiCoreClientDataModel,
} from "@a2ui/web_core/v0_9";
import genuiCatalogContract from "../catalogs/genui-catalog.json";

export const A2UI_VERSION = "v0.9";
export const A2UI_BASIC_CATALOG_ID =
  "https://a2ui.org/specification/v0_9/basic_catalog.json";
export const GENUI_CATALOG_ID = genuiCatalogContract.catalogId;
export const A2UI_TOOL_RESULT_KEY =
  genuiCatalogContract.transport.toolResultKey;

export interface Theme {
  primaryColor?: string;
  iconUrl?: string;
  agentDisplayName?: string;
  [key: string]: unknown;
}

export type Envelope = A2uiMessage;
export type UserAction = A2uiClientAction;
export type A2UICapabilities = A2uiClientCapabilities;
export type A2UIClientDataModel = A2uiCoreClientDataModel;

export interface A2UIError {
  code: string;
  surfaceId?: string;
  path?: string;
  message: string;
  details?: unknown;
}

export interface A2UIClientBundle {
  version: typeof A2UI_VERSION;
  action?: UserAction;
  capabilities: A2UICapabilities;
  clientDataModel?: A2UIClientDataModel;
  errors?: A2UIError[];
}
