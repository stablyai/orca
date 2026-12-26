import { AudioPlayerApi } from "@a2ui/web_core/v0_9/basic_catalog";
import React from "react";
import { Text, View } from "react-native";

import { createReactComponent } from "../../adapter";

export const AudioPlayer = createReactComponent(AudioPlayerApi, () => {
  return (
    <View className="m-a2ui-leaf w-full rounded-2xl border border-a2ui-border dark:border-a2ui-dark-border p-a2ui-container">
      <Text className="text-sm font-semibold text-a2ui-text dark:text-a2ui-dark-text">
        Audio playback is not supported yet.
      </Text>
    </View>
  );
});
