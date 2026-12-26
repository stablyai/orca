import { SliderApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Host, Slider as ComposeSlider, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { fillMaxWidth, paddingAll } from "@expo/ui/jetpack-compose/modifiers";
import React from "react";
import { useColorScheme } from "react-native";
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
  const [
    lightPrimary,
    darkPrimary,
    lightBorder,
    darkBorder,
  ] = useCSSVariable([
    "--color-a2ui-primary",
    "--color-a2ui-dark-primary",
    "--color-a2ui-border",
    "--color-a2ui-dark-border",
  ]);
  const min = typeof props.min === "number" ? props.min : 0;
  const max = typeof props.max === "number" ? props.max : 100;
  const value = sliderValue(props.value, min, max);
  const validationMessage = props.validationErrors?.[0];
  const primary = String(colorScheme === "dark" ? darkPrimary : lightPrimary);
  const border = String(colorScheme === "dark" ? darkBorder : lightBorder);

  const handleValueChange = (nextValue: number) => {
    props.setValue(Math.min(max, Math.max(min, nextValue)));
  };

  return (
    <Host
      colorScheme={colorScheme === "dark" ? "dark" : "light"}
      matchContents={{ vertical: true }}
      style={{ width: "100%" }}
    >
      {props.label ? (
        <ComposeText style={{ fontSize: 14, fontWeight: "600" }}>
          {`${props.label}: ${displayValue(value)}`}
        </ComposeText>
      ) : (
        <ComposeText style={{ fontSize: 14, fontWeight: "600" }}>
          {displayValue(value)}
        </ComposeText>
      )}
      <ComposeSlider
        value={value}
        min={min}
        max={max}
        onValueChange={handleValueChange}
        colors={{
          thumbColor: primary,
          activeTrackColor: primary,
          inactiveTrackColor: border,
        }}
        modifiers={[fillMaxWidth(), paddingAll(4)]}
      />
      {validationMessage ? (
        <ComposeText color="#dc2626" style={{ fontSize: 12 }}>
          {validationMessage}
        </ComposeText>
      ) : null}
    </Host>
  );
});
