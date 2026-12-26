import {
  A2UI_VERSION,
  GENUI_CATALOG_ID,
} from "./types";

export type A2UIComponentSupport = "supported" | "partial" | "placeholder" | "skipped";

export interface A2UIComponentCapability {
  component: string;
  support: A2UIComponentSupport;
  note?: string;
}

export interface A2UICatalogCapabilities {
  version: typeof A2UI_VERSION;
  catalogId: typeof GENUI_CATALOG_ID;
  supportedCatalogIds: string[];
  components: A2UIComponentCapability[];
}

export const GENUI_COMPONENT_CAPABILITIES: A2UIComponentCapability[] = [
  { component: "Text", support: "supported" },
  { component: "Image", support: "supported" },
  { component: "Icon", support: "supported" },
  { component: "Row", support: "supported" },
  { component: "Column", support: "supported" },
  { component: "List", support: "partial", note: "Template scope needs dedicated fixture coverage." },
  { component: "Card", support: "supported" },
  { component: "Divider", support: "supported" },
  { component: "Button", support: "supported" },
  { component: "TextField", support: "supported" },
  { component: "CheckBox", support: "supported" },
  { component: "ChoicePicker", support: "partial", note: "Single selection implemented; multiple selection, chips, and filterable pending." },
  { component: "Slider", support: "supported" },
  { component: "DateTimeInput", support: "partial", note: "Expo UI native date/time picker implemented; detailed date-only/time-only QA pending." },
  { component: "Tabs", support: "partial" },
  { component: "Modal", support: "partial" },
  { component: "Leaderboard", support: "supported" },
];

export function getGenUICatalogCapabilities(): A2UICatalogCapabilities {
  return {
    version: A2UI_VERSION,
    catalogId: GENUI_CATALOG_ID,
    supportedCatalogIds: [GENUI_CATALOG_ID],
    components: GENUI_COMPONENT_CAPABILITIES,
  };
}
