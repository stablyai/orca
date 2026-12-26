import { DividerApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Host, HorizontalDivider, VerticalDivider } from "@expo/ui/jetpack-compose";
import { fillMaxHeight, fillMaxWidth } from "@expo/ui/jetpack-compose/modifiers";
import React from "react";
import { useColorScheme } from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";

export const Divider = createReactComponent(DividerApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const [lightBorder, darkBorder] = useCSSVariable([
    "--color-a2ui-border",
    "--color-a2ui-dark-border",
  ]);
  const borderColor = String(colorScheme === "dark" ? darkBorder : lightBorder);

  return (
    <Host
      colorScheme={colorScheme === "dark" ? "dark" : "light"}
      matchContents={{ vertical: true }}
      style={props.axis === "vertical" ? { height: "100%" } : { width: "100%" }}
    >
      {props.axis === "vertical" ? (
        <VerticalDivider color={borderColor} modifiers={[fillMaxHeight()]} />
      ) : (
        <HorizontalDivider color={borderColor} modifiers={[fillMaxWidth()]} />
      )}
    </Host>
  );
});
