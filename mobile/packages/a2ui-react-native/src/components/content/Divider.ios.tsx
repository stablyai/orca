import { DividerApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Divider as SwiftDivider, Host } from "@expo/ui/swift-ui";
import React from "react";
import { View } from "react-native";

import { createReactComponent } from "../../adapter";

export const Divider = createReactComponent(DividerApi, ({ props }) => {
  if (props.axis === "vertical") {
    return (
      <View className="m-a2ui-leaf h-full min-h-6 w-px bg-a2ui-border dark:bg-a2ui-dark-border" />
    );
  }

  return (
    <View className="m-a2ui-leaf w-full">
      <Host matchContents={{ vertical: true }} style={{ width: "100%" }}>
        <SwiftDivider />
      </Host>
    </View>
  );
});
