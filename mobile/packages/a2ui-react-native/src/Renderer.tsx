import React, { useEffect } from "react";
import { Text, View } from "react-native";

import type { UserAction } from "./types";
import { useA2UIEngine, useA2UISurface, useA2UIVersion } from "./EngineContext";
import { A2UISurface } from "./A2UISurface";
import { A2UIErrorBoundary } from "./ErrorBoundary";

export type ActionHandler = (action: UserAction) => void;

export function A2UIRenderer({
  surfaceId,
  onAction,
}: {
  surfaceId: string;
  onAction?: ActionHandler;
}) {
  const engine = useA2UIEngine();
  const surface = useA2UISurface(surfaceId);
  const version = useA2UIVersion();

  useEffect(() => {
    if (onAction) {
      engine.setActionHandler(onAction);
    }
  }, [engine, onAction]);

  if (!surface) {
    if (!__DEV__) return null;
    return (
      <View className="my-2 rounded-xl border border-dashed border-a2ui-border p-3 dark:border-a2ui-dark-border">
        <Text className="text-xs font-semibold text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
          Missing A2UI surface: {surfaceId}
        </Text>
      </View>
    );
  }

  return (
    <A2UIErrorBoundary surfaceId={surfaceId} resetKey={version}>
      <View collapsable={false} style={{ width: "100%" }}>
        <A2UISurface surface={surface} />
      </View>
    </A2UIErrorBoundary>
  );
}
