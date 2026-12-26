import { SliderApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Host, Slider as SwiftSlider } from "@expo/ui/swift-ui";
import { tint } from "@expo/ui/swift-ui/modifiers";
import React from "react";
import { Text, useColorScheme, View } from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";

function sliderValue(value: unknown, min: number, max: number): number {
  const numericValue = typeof value === "number" ? value : min;
  return Math.min(max, Math.max(min, numericValue));
}

function displayValue(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export const Slider = createReactComponent(SliderApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const [lightPrimary, darkPrimary] = useCSSVariable([
    "--color-a2ui-primary",
    "--color-a2ui-dark-primary",
  ]);
  const min = typeof props.min === "number" ? props.min : 0;
  const max = typeof props.max === "number" ? props.max : 100;
  const value = sliderValue(props.value, min, max);
  const validationMessage = props.validationErrors?.[0];
  const accentColor = String(colorScheme === "dark" ? darkPrimary : lightPrimary);

  const handleValueChange = (nextValue: number) => {
    props.setValue(Math.min(max, Math.max(min, nextValue)));
  };

  return (
    <View className="m-a2ui-leaf w-full gap-2">
      <View className="flex-row items-center justify-between gap-3">
        {props.label ? (
          <Text className="text-sm font-semibold text-a2ui-text dark:text-a2ui-dark-text">
            {props.label}
          </Text>
        ) : null}
        <Text className="text-sm font-semibold text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
          {displayValue(value)}
        </Text>
      </View>
      <Host
        colorScheme={colorScheme === "dark" ? "dark" : "light"}
        matchContents={{ vertical: true }}
        style={{ width: "100%" }}
      >
        <SwiftSlider
          value={value}
          min={min}
          max={max}
          onValueChange={handleValueChange}
          modifiers={[tint(accentColor)]}
        />
      </Host>
      {validationMessage ? (
        <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
          {validationMessage}
        </Text>
      ) : null}
    </View>
  );
});
