import React from "react";
import { Text, View } from "react-native";

export function Placeholder({ name }: { name: string }) {
  return (
    <View
      className="my-2 items-center justify-center rounded-2xl border border-dashed border-a2ui-border bg-a2ui-surface-muted/50 p-4 dark:border-a2ui-dark-border dark:bg-a2ui-dark-surface-muted/50"
      accessibilityLabel={`${name} placeholder`}
    >
      <Text className="text-xs font-semibold text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
        {name} (not implemented)
      </Text>
    </View>
  );
}
