# @genui/a2ui-react-native

A transport-agnostic React Native renderer for official **A2UI v0.9** message
envelopes. It owns surface lifecycle, catalogs, data binding, actions,
functions, validation errors, and native presentation. It does not own chat,
AG-UI, TanStack AI, network transport, or server behavior.

The package is currently private and consumed as a workspace dependency while
its public API settles.

## Simple Usage

Use `A2UIRendererView` when an application has an envelope array and wants the
package to own the engine instance:

```tsx
import {
  A2UIRendererView,
  type Envelope,
  type UserAction,
} from "@genui/a2ui-react-native";

export function GeneratedSurface({
  envelopes,
  onAction,
}: {
  envelopes: Envelope[];
  onAction: (action: UserAction) => void;
}) {
  return (
    <A2UIRendererView envelopes={envelopes} onAction={onAction} />
  );
}
```

The renderer discovers active `surfaceId` values from the envelopes. Pass an
explicit `surfaceId` only when the application wants to render one surface.

## Long-Lived Runtime

Chat applications usually own one engine for the conversation and apply
envelopes as they arrive:

```tsx
import {
  A2UIEngineProvider,
  A2UIRenderer,
  createA2UIEngine,
  type Envelope,
} from "@genui/a2ui-react-native";

const engine = createA2UIEngine();

export function applyAgentUI(envelopes: Envelope[]) {
  engine.applyEnvelopes(envelopes);
}

export function GeneratedSurface({ surfaceId }: { surfaceId: string }) {
  return (
    <A2UIEngineProvider engine={engine}>
      <A2UIRenderer surfaceId={surfaceId} />
    </A2UIEngineProvider>
  );
}
```

Use this API when the app owns stream ingestion, surface placement, action
forwarding, or replay after Fast Refresh.

## Client Bundle And Actions

`buildA2UIBundle` creates the renderer-owned metadata that an application can
forward to any agent transport:

```ts
import { buildA2UIBundle, type UserAction } from "@genui/a2ui-react-native";

export function buildAgentMetadata(action?: UserAction) {
  return {
    a2ui: buildA2UIBundle({ engine, action }),
  };
}
```

Register an action handler on the engine to connect native A2UI controls to the
application's transport:

```ts
engine.setActionHandler((action) => {
  sendActionToAgent(action);
});
```

## Catalogs

The package ships with the implemented Basic presenters and the GenUI demo
catalog. Applications can define additional native catalogs from component
specifications and presenters:

```ts
import {
  defineNativeCatalog,
  extractModelCatalogSchema,
} from "@genui/a2ui-react-native";

const catalog = defineNativeCatalog(specs, presenters, {
  catalogId: "urn:example:a2ui:catalog:v1",
});

const modelSchema = extractModelCatalogSchema(catalog);
```

The extracted schema can constrain model-generated UI to the same contract the
native renderer supports.

## Public Boundary

The stable package entry point exposes:

- `A2UIRenderer` and `A2UIRendererView`
- `A2UIEngineProvider` and engine hooks
- `createA2UIEngine`
- `buildA2UIBundle`
- catalog definition and schema extraction helpers
- envelope journal helpers
- envelope, action, error, theme, and capability types

Component implementation files remain internal unless intentionally exported
through the package root.

## Design Rules

- Input is official A2UI envelopes, not a simplified component `spec` object.
- `surfaceId` is part of the A2UI lifecycle and identifies update/delete targets.
- The engine processes protocol messages through `@a2ui/web_core` v0.9.
- Unsupported or malformed messages become structured renderer errors.
- Transport, chat history, surface placement, and persistence stay app-owned.
- The package must not import AG-UI, TanStack AI, Hono, server URLs, or app state.
