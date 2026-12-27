import type { ComponentApi } from "@a2ui/web_core/v0_9";
import { Catalog } from "@a2ui/web_core/v0_9";
import { z, type ZodObject, type ZodRawShape } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { ReactComponentImplementation } from "./adapter";
import { createReactComponent } from "./adapter";

export interface ModelCatalogSchema {
  catalogId: string;
  components: Record<string, Record<string, unknown>>;
}

const toJsonSchema = zodToJsonSchema as unknown as (
  schema: unknown,
  options: { target: "jsonSchema7"; $refStrategy: "none" },
) => unknown;

// One default catalog identity: defineNativeCatalog registers it, the model-schema helper
// advertises it, and an omitted id must not produce two different identities.
const DEFAULT_NATIVE_CATALOG_ID = "genui://native-catalog";

/**
 * Description contract for an A2UI component: its props schema and an optional AI description.
 */
export interface ComponentSpec<T extends ZodRawShape = ZodRawShape> {
  props: ZodObject<T>;
  description?: string;
}

/**
 * A registry matching component names to their schema specifications.
 */
export type CatalogSpecs = Record<string, ComponentSpec<any>>;

/**
 * Helper to extract the TypeScript props type of a component from its spec.
 */
export type PropsOfSpec<D extends CatalogSpecs, K extends keyof D> = z.infer<
  D[K]["props"]
>;

/**
 * React props passed to a component's render implementation.
 */
export interface ComponentPresenterProps<T = Record<string, unknown>> {
  props: T;
  children?: (id: string, basePath?: string) => React.ReactNode;
  dispatch?: (action: any) => void;
}

/**
 * Presenter component signature for rendering A2UI elements.
 */
export type ComponentPresenter<T = Record<string, unknown>> = React.FC<
  ComponentPresenterProps<T>
>;

/**
 * Mapping of component names to their React presentation renderers.
 */
export type CatalogPresenters<D extends CatalogSpecs> = {
  [K in keyof D]: ComponentPresenter<z.infer<D[K]["props"]>>;
};

const catalogSpecs = new WeakMap<Catalog<ReactComponentImplementation>, CatalogSpecs>();

/**
 * Compiles a catalog of component specifications and React renderers into an A2UI Catalog registry.
 */
export function defineNativeCatalog<D extends CatalogSpecs>(
  specs: D,
  presenters: CatalogPresenters<D>,
  options?: {
    catalogId?: string;
    basicCatalog?: Catalog<ReactComponentImplementation>;
    includeBasicCatalog?: boolean;
  },
): Catalog<ReactComponentImplementation> {
  const catalogId = options?.catalogId ?? DEFAULT_NATIVE_CATALOG_ID;
  const includeBasic = options?.includeBasicCatalog === true;
  const basicCatalog = options?.basicCatalog;

  const compiledComponents: ReactComponentImplementation[] = [];

  for (const [name, spec] of Object.entries(specs)) {
    const api: ComponentApi = {
      name,
      schema: spec.props,
    };

    const presenter = (presenters as Record<string, ComponentPresenter<any>>)[
      name
    ];

    // Wrap the presenter in the binding lifecycle adapter
    const wrappedComponent = createReactComponent(
      api,
      ({ props, buildChild, context }) => {
        const Render = presenter;
        const dispatch = (action: any) => context.dispatchAction(action);
        return (
          <Render props={props} dispatch={dispatch}>
            {buildChild}
          </Render>
        );
      },
    );

    compiledComponents.push(wrappedComponent);
  }

  // Merge built-in basic catalog components if requested
  const allComponents =
    includeBasic && basicCatalog
      ? [...Array.from(basicCatalog.components.values()), ...compiledComponents]
      : compiledComponents;

  const functions =
    includeBasic && basicCatalog
      ? Array.from(basicCatalog.functions.values())
      : [];

  const catalog = new Catalog<ReactComponentImplementation>(
    catalogId,
    allComponents,
    functions,
  );

  catalogSpecs.set(catalog, specs);
  return catalog;
}

/**
 * Serializes a renderable native catalog into the A2UI inline catalog shape that
 * can be sent to a model as its UI contract.
 */
export function extractModelCatalogSchema(
  catalog: Catalog<ReactComponentImplementation>,
): ModelCatalogSchema {
  const specs = catalogSpecs.get(catalog);
  const components: ModelCatalogSchema["components"] = {};

  for (const [name, component] of catalog.components) {
    components[name] = componentToInlineSchema(
      name,
      component.schema as ZodObject<any>,
      specs?.[name]?.description,
    );
  }

  return { catalogId: catalog.id, components };
}

/**
 * Serializes catalog specs without requiring React renderers. Useful for
 * server-only prompt construction and tests.
 */
export function extractModelCatalogSchemaFromSpecs(
  specs: CatalogSpecs,
  options?: { catalogId?: string },
): ModelCatalogSchema {
  const components: ModelCatalogSchema["components"] = {};

  for (const [name, spec] of Object.entries(specs)) {
    components[name] = componentToInlineSchema(name, spec.props, spec.description);
  }

  return {
    catalogId: options?.catalogId ?? DEFAULT_NATIVE_CATALOG_ID,
    components,
  };
}

function componentToInlineSchema(
  name: string,
  props: ZodObject<any>,
  description?: string,
): Record<string, unknown> {
  // $refStrategy "none": a Zod instance reused across props (DynamicValueSchema in
  // LeaderboardSpec) would otherwise emit a $ref the allOf move below leaves unresolved.
  const jsonSchema = toJsonSchema(props, {
    target: "jsonSchema7",
    $refStrategy: "none",
  }) as {
    properties?: Record<string, unknown>;
    required?: string[];
    description?: string;
  };

  return {
    ...(description ? { description } : {}),
    allOf: [
      { $ref: "common_types.json#/$defs/ComponentCommon" },
      {
        properties: {
          component: { const: name },
          ...(jsonSchema.properties ?? {}),
        },
        required: ["component", ...(jsonSchema.required ?? [])],
      },
    ],
  };
}

/** @internal Compatibility alias while older app code migrates. */
export const createCatalog = defineNativeCatalog;
/** @internal Compatibility alias while older app code migrates. */
export const extractSchema = extractModelCatalogSchemaFromSpecs;
