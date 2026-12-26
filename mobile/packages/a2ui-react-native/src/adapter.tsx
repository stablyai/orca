import {
  ComponentApi,
  type ComponentContext,
  GenericBinder,
  InferredComponentApiSchemaType,
  ResolveA2uiProps,
} from "@a2ui/web_core/v0_9";
import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";

export interface ReactComponentImplementation extends ComponentApi {
  render: React.FC<{
    context: ComponentContext;
    buildChild: (id: string, basePath?: string) => React.ReactNode;
  }>;
}

export type RenderProps<T> = {
  props: T;
  buildChild: (id: string, basePath?: string) => React.ReactNode;
  context: ComponentContext;
};

type RuntimeSlotProps = {
  context: ComponentContext;
  buildChild: (id: string, basePath?: string) => React.ReactNode;
};

export function createReactComponent<Api extends ComponentApi>(
  api: Api,
  NativeView: React.FC<
    RenderProps<ResolveA2uiProps<InferredComponentApiSchemaType<Api>>>
  >,
): ReactComponentImplementation {
  type Props = ResolveA2uiProps<InferredComponentApiSchemaType<Api>>;

  const StableNativeView = memo(NativeView, (prev, next) => {
    return (
      prev.props === next.props &&
      prev.context.componentModel.id === next.context.componentModel.id &&
      prev.context.dataContext.path === next.context.dataContext.path
    );
  });

  const RenderBoundComponent: React.FC<RuntimeSlotProps> = ({
    context,
    buildChild,
  }) => {
    const props = useBoundA2UIProps<Props>(api, context);

    return (
      <StableNativeView
        props={props}
        buildChild={buildChild}
        context={context}
      />
    );
  };

  return {
    name: api.name,
    schema: api.schema,
    render: RenderBoundComponent,
  };
}

function useBoundA2UIProps<Props>(
  api: ComponentApi,
  context: ComponentContext,
): Props {
  const binder = useMemo(
    () => new GenericBinder<Props>(context, api.schema),
    [api, context],
  );

  const subscribe = useCallback(
    (notify: () => void) => {
      const subscription = binder.subscribe(notify);
      return () => subscription.unsubscribe();
    },
    [binder],
  );

  const getSnapshot = useCallback(() => binder.snapshot, [binder]);
  const props = useSyncExternalStore(subscribe, getSnapshot);

  useEffect(() => {
    return () => {
      binder.dispose();
    };
  }, [binder]);

  return (props ?? {}) as Props;
}

export function createBinderlessComponent(
  api: ComponentApi,
  NativeView: React.FC<RuntimeSlotProps>,
): ReactComponentImplementation {
  return {
    name: api.name,
    schema: api.schema,
    render: NativeView,
  };
}
