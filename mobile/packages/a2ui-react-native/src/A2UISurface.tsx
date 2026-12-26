import React, { useSyncExternalStore, memo, useMemo, useCallback } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import {
  type SurfaceModel,
  ComponentContext,
  type ComponentModel,
} from "@a2ui/web_core/v0_9";
import type { ReactComponentImplementation } from "./adapter";

const A2UINodeRenderer = memo(
  ({
    surfaceModel,
    componentId,
    dataModelPath,
    adapter,
    componentModel,
  }: {
    surfaceModel: SurfaceModel<ReactComponentImplementation>;
    componentId: string;
    dataModelPath: string;
    componentModel: ComponentModel;
    adapter: ReactComponentImplementation;
  }) => {
    const Component = adapter.render;

    // Rebuild when the model object changes, even if id/path stay the same.
    // A2UI uses model replacement for component recreation/type changes.
    const bindingContext = useMemo(
      () => {
        void componentModel;
        return new ComponentContext(surfaceModel, componentId, dataModelPath);
      },
      [surfaceModel, componentId, dataModelPath, componentModel],
    );

    const renderChild = useCallback(
      (childId: string, specificDataPath?: string) => {
        const targetPath = specificDataPath || bindingContext.dataContext.path;
        return (
          <A2UIComponentSlot
            key={`${childId}-${targetPath}`}
            surfaceModel={surfaceModel}
            componentId={childId}
            dataModelPath={targetPath}
          />
        );
      },
      [surfaceModel, bindingContext.dataContext.path],
    );

    return <Component context={bindingContext} buildChild={renderChild} />;
  },
);
A2UINodeRenderer.displayName = "A2UINodeRenderer";

export const A2UIComponentSlot: React.FC<{
  surfaceModel: SurfaceModel<ReactComponentImplementation>;
  componentId: string;
  dataModelPath: string;
}> = ({ surfaceModel, componentId, dataModelPath }) => {
  const componentPresenceStore = useMemo(() => {
    let updateCounter = 0;
    return {
      subscribe: (onStoreChange: () => void) => {
        const createSub = surfaceModel.componentsModel.onCreated.subscribe((comp) => {
          if (comp.id === componentId) {
            updateCounter++;
            onStoreChange();
          }
        });
        const deleteSub = surfaceModel.componentsModel.onDeleted.subscribe((deletedId) => {
          if (deletedId === componentId) {
            updateCounter++;
            onStoreChange();
          }
        });
        return () => {
          createSub.unsubscribe();
          deleteSub.unsubscribe();
        };
      },
      getSnapshot: () => {
        const model = surfaceModel.componentsModel.get(componentId);
        return model ? `${model.type}-${updateCounter}` : `missing-${updateCounter}`;
      },
    };
  }, [surfaceModel, componentId]);

  useSyncExternalStore(
    componentPresenceStore.subscribe,
    componentPresenceStore.getSnapshot,
  );

  const componentModel = surfaceModel.componentsModel.get(componentId);

  if (!componentModel) {
    return (
      <View className="my-1 min-h-[48px] flex-row items-center justify-center gap-2 rounded-xl bg-a2ui-surface-muted p-3.5 dark:bg-a2ui-dark-surface-muted">
        <ActivityIndicator size="small" color="#a1a1aa" />
        <Text className="text-xs font-medium text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
          Streaming component...
        </Text>
      </View>
    );
  }

  const componentImpl = surfaceModel.catalog.components.get(componentModel.type);

  if (!componentImpl) {
    return (
      <View className="my-1 rounded-xl border border-a2ui-danger/30 bg-transparent p-3 dark:border-a2ui-dark-danger/30">
        <Text className="text-xs font-semibold text-a2ui-danger dark:text-a2ui-dark-danger">
          Unregistered block: {componentModel.type}
        </Text>
      </View>
    );
  }

  return (
    <A2UINodeRenderer
      surfaceModel={surfaceModel}
      componentId={componentId}
      dataModelPath={dataModelPath}
      componentModel={componentModel}
      adapter={componentImpl}
    />
  );
};
A2UIComponentSlot.displayName = "A2UIComponentSlot";

export const A2UISurface: React.FC<{
  surface: SurfaceModel<ReactComponentImplementation>;
}> = ({ surface }) => {
  return <A2UIComponentSlot surfaceModel={surface} componentId="root" dataModelPath="/" />;
};
